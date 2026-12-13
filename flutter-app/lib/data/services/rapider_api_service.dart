import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import '../models/orchestrator_models.dart';

class RapiderApiException implements Exception {
  RapiderApiException(this.message, {this.statusCode});

  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

class RapiderApiService {
  RapiderApiService({http.Client? client}) : _client = client ?? http.Client();

  static const int kDefaultPageSize = 20;

  final http.Client _client;

  static const _fallbackModels = <Map<String, dynamic>>[
    {'id': 'gemini-3.8-flash-medium', 'label': 'Gemini 3.8 Flash (Medium)'},
    {'id': 'gemini-4-hydrogen-high', 'label': 'Gemini 4 Hydrogen (High)'},
    {'id': 'gemini-4-hydrogen-medium', 'label': 'Gemini 4 Hydrogen (Medium)'},
    {'id': 'claude-sonnet-5-5-medium', 'label': 'Claude Sonnet 5.5 (Medium)'},
    {'id': 'claude-opus-5-5-medium', 'label': 'Claude Opus 5.5 (Medium)'},
  ];

  bool _shouldFallbackToDirectRest(RapiderApiException e) =>
      e.statusCode != null && (e.statusCode == 404 || e.statusCode! >= 500);

  String _stripBearer(String token) =>
      token.trim().replaceFirst(RegExp(r'^Bearer\s+', caseSensitive: false), '').trim();

  Map<String, dynamic> _decodeJwtPayload(String token) {
    final bare = _stripBearer(token);
    final parts = bare.split('.');
    if (parts.length < 2) {
      throw RapiderApiException('Invalid authentication token format.', statusCode: 401);
    }
    try {
      final decoded = utf8.decode(base64Url.decode(base64Url.normalize(parts[1])));
      final parsed = jsonDecode(decoded);
      if (parsed is Map<String, dynamic>) return parsed;
    } catch (_) {}
    throw RapiderApiException('Failed to decode authentication token.', statusCode: 401);
  }

  Future<List<Map<String, dynamic>>> _fetchListJson(
    String baseUrl,
    String path, {
    required String token,
    Map<String, dynamic>? filter,
  }) async {
    final res = await _requestJson(
      'GET',
      baseUrl,
      path,
      token: token,
      query: filter != null ? {'filter': jsonEncode(filter)} : null,
    );
    return (res['data'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .toList();
  }

  Future<int?> _fetchCountDirect(
    String baseUrl, {
    required String token,
    required Map<String, dynamic> where,
  }) async {
    try {
      final res = await _requestJson(
        'GET',
        baseUrl,
        '/work-items/count',
        token: token,
        query: {'where': jsonEncode(where)},
      );
      final rawCount = res['count'];
      if (rawCount is num) return rawCount.toInt();
    } catch (_) {}
    return null;
  }

  Map<String, dynamic> _buildDirectWorkItemWhere({
    required dynamic statusFilter,
    required String scopeMode,
    required String filterPid,
    required Set<String> myProjectIds,
    required List<WorkspaceInfo> workspaces,
    String? search,
  }) {
    final conditions = <Map<String, dynamic>>[
      {'kind': 'task'},
      {'status': statusFilter},
    ];
    if (filterPid.isNotEmpty) {
      conditions.add({'projectId': filterPid});
    } else if (scopeMode == 'mine' && myProjectIds.isNotEmpty) {
      conditions.add({
        'projectId': {'inq': myProjectIds.toList()},
      });
    }
    final q = (search ?? '').trim();
    if (q.isNotEmpty) {
      final escaped = RegExp.escape(q);
      final likeClause = {'like': '.*$escaped.*', 'options': 'i'};
      final qLower = q.toLowerCase();
      final matchingWsIds = workspaces
          .where((w) =>
              w.name.toLowerCase().contains(qLower) ||
              (w.key ?? '').toLowerCase().contains(qLower))
          .map((w) => w.id)
          .where((id) => id.isNotEmpty)
          .toList();
      final orClauses = <Map<String, dynamic>>[
        {'title': likeClause},
        {'summary': likeClause},
        {'bodyMarkdown': likeClause},
        {'status': likeClause},
        {'preferredModel': likeClause},
        {'outcome': likeClause},
        {'id': likeClause},
        if (matchingWsIds.isNotEmpty)
          {
            'projectId': {'inq': matchingWsIds},
          },
      ];
      conditions.add({'or': orClauses});
    }
    return conditions.length == 1 ? conditions.first : {'and': conditions};
  }

  Future<String> _acquireProjectScopedToken({
    required String serverUrl,
    required String token,
    required String projectId,
  }) async {
    final bareToken = _stripBearer(token);
    try {
      final res = await _requestJson(
        'POST',
        serverUrl,
        '/users/change-active-project',
        token: bareToken,
        body: {'projectId': projectId},
      );
      final nextTok = (res['authenticationToken'] ?? '').toString();
      if (nextTok.isNotEmpty) return nextTok;
      return bareToken;
    } on RapiderApiException catch (e) {
      if (e.statusCode == 401 || e.statusCode == 403) {
        try {
          final adminRes = await _requestJson(
            'POST',
            serverUrl,
            '/admin/users/change-active-project',
            token: bareToken,
            body: {'projectId': projectId},
          );
          final nextTok = (adminRes['authenticationToken'] ?? '').toString();
          if (nextTok.isNotEmpty) return nextTok;
        } catch (_) {}
      }
      return bareToken;
    }
  }

  double _effectiveQueueOrder(Map<String, dynamic> item) {
    final q = item['queueOrder'];
    if (q is num && q.isFinite) return q.toDouble();
    for (final key in const ['occurredAt', 'createdDate']) {
      final raw = item[key]?.toString();
      if (raw != null && raw.isNotEmpty) {
        final dt = DateTime.tryParse(raw);
        if (dt != null) return dt.millisecondsSinceEpoch.toDouble();
      }
    }
    return DateTime.now().millisecondsSinceEpoch.toDouble();
  }

  Future<double> _computeTopQueueOrder(String serverUrl, String token) async {
    try {
      final existing = await _fetchListJson(
        serverUrl,
        '/work-items',
        token: token,
        filter: {
          'where': {
            'kind': 'task',
            'status': {
              'inq': ['open', 'queued'],
            },
          },
          'fields': {'queueOrder': true, 'createdDate': true, 'occurredAt': true},
          'limit': 100,
        },
      );
      if (existing.isEmpty) return 1000.0;
      var minOrder = _effectiveQueueOrder(existing.first);
      for (final item in existing.skip(1)) {
        final ord = _effectiveQueueOrder(item);
        if (ord < minOrder) minOrder = ord;
      }
      return minOrder - 1000.0;
    } catch (_) {
      return 1000.0;
    }
  }

  Future<({List<WorkspaceInfo> workspaces, Set<String> myProjectIds, Map<String, String> names})>
      _loadWorkspacesDirect(String serverUrl, String token, String? personId) async {
    final projectsFuture = _fetchListJson(
      serverUrl,
      '/projects',
      token: token,
      filter: {
        'fields': {'id': true, 'name': true, 'key': true, 'createdById': true},
        'order': ['name ASC'],
        'limit': 250,
      },
    );
    final membershipsFuture = (personId != null && personId.isNotEmpty)
        ? _fetchListJson(
            serverUrl,
            '/person-projects',
            token: token,
            filter: {
              'where': {'personId': personId},
              'limit': 500,
            },
          ).catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final results = await Future.wait([projectsFuture, membershipsFuture]);
    final projects = results[0];
    final memberships = results[1];

    final myIds = <String>{};
    for (final m in memberships) {
      final pid = m['projectId']?.toString();
      if (pid != null && pid.isNotEmpty) myIds.add(pid);
    }
    for (final p in projects) {
      final pid = p['id']?.toString();
      final createdById = p['createdById']?.toString();
      if (pid != null && pid.isNotEmpty && personId != null && createdById == personId) {
        myIds.add(pid);
      }
    }

    final names = <String, String>{};
    final workspaces = <WorkspaceInfo>[];
    for (final p in projects) {
      final id = (p['id'] ?? '').toString();
      if (id.isEmpty) continue;
      final name = (p['name'] ?? id).toString();
      names[id] = name;
      workspaces.add(
        WorkspaceInfo(
          id: id,
          name: name,
          key: p['key']?.toString(),
          isMember: myIds.contains(id),
        ),
      );
    }
    return (workspaces: workspaces, myProjectIds: myIds, names: names);
  }

  Uri _buildUri(String baseUrl, String path, [Map<String, String>? query]) {
    final cleanBase = baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    final cleanPath = path.startsWith('/') ? path : '/$path';
    final uri = Uri.parse('$cleanBase$cleanPath');
    if (query == null || query.isEmpty) return uri;
    return uri.replace(queryParameters: query);
  }

  Future<Map<String, dynamic>> _requestJson(
    String method,
    String baseUrl,
    String path, {
    String? token,
    Map<String, String>? query,
    Object? body,
  }) async {
    final uri = _buildUri(baseUrl, path, query);
    final headers = <String, String>{
      'Accept': 'application/json',
      if (body != null) 'Content-Type': 'application/json',
      if (token != null && token.isNotEmpty) 'Authorization': token,
    };
    final encoded = body != null ? jsonEncode(body) : null;

    late http.Response res;
    switch (method.toUpperCase()) {
      case 'GET':
        res = await _client.get(uri, headers: headers);
        break;
      case 'POST':
        res = await _client.post(uri, headers: headers, body: encoded);
        break;
      case 'PATCH':
        res = await _client.patch(uri, headers: headers, body: encoded);
        break;
      default:
        throw RapiderApiException('Unsupported HTTP method $method');
    }

    Map<String, dynamic> decoded = const {};
    if (res.body.isNotEmpty) {
      try {
        final raw = jsonDecode(res.body);
        if (raw is Map<String, dynamic>) {
          decoded = raw;
        } else {
          decoded = {'data': raw};
        }
      } catch (_) {}
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      final errObj = decoded['error'];
      final msg = (errObj is Map ? errObj['message'] : null) ??
          decoded['message'] ??
          'HTTP ${res.statusCode}';
      throw RapiderApiException(msg.toString(), statusCode: res.statusCode);
    }
    return decoded;
  }

  Future<({String token, AdminProfile profile})> signIn({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    final loginRes = await _requestJson(
      'POST',
      serverUrl,
      '/users/login',
      body: {'username': username, 'password': password},
    );
    var token = (loginRes['authenticationToken'] ?? '').toString();
    if (token.isEmpty) {
      throw RapiderApiException('Authentication failed: no token returned.');
    }

    // Upgrade to active Person profile when available
    try {
      final peopleRes = await _requestJson(
        'GET',
        serverUrl,
        '/users/people',
        token: token,
      );
      final rawPeople = peopleRes['data'] ?? peopleRes['people'];
      if (rawPeople is List && rawPeople.isNotEmpty && rawPeople.first is Map) {
        final firstId = rawPeople.first['id']?.toString();
        if (firstId != null && firstId.isNotEmpty) {
          final switched = await _requestJson(
            'POST',
            serverUrl,
            '/users/change-active-person',
            token: token,
            body: {'personId': firstId},
          );
          final nextTok = (switched['authenticationToken'] ?? '').toString();
          if (nextTok.isNotEmpty) token = nextTok;
        }
      }
    } catch (_) {}

    final profile = await verifyAdminMe(serverUrl: serverUrl, token: token);
    return (token: token, profile: profile);
  }

  Future<AdminProfile> verifyAdminMe({
    required String serverUrl,
    required String token,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/me',
        token: token,
      );
      return AdminProfile.fromJson(json);
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      // Verify token is still valid live against /users/people
      await _requestJson('GET', serverUrl, '/users/people', token: token);
      final claims = _decodeJwtPayload(token);
      final scopes = (claims['scope'] as List<dynamic>? ?? const [])
          .map((s) => s.toString())
          .toList();
      if (!scopes.contains('admin')) {
        throw RapiderApiException(
          'Admin permission scope is required to access the Task Orchestrator Admin API.',
          statusCode: 403,
        );
      }
      return AdminProfile(
        userId: (claims['userId'] ?? '').toString(),
        username: (claims['username'] ?? '').toString(),
        personId: claims['personId']?.toString(),
        personFullName: claims['personFullName']?.toString(),
        scopes: scopes,
      );
    }
  }

  Future<OrchestratorOverview> fetchOverview({
    required String serverUrl,
    required String token,
    String workspaceScope = 'mine',
    String? projectId,
    int queueLimit = kDefaultPageSize,
    int queueSkip = 0,
    int draftLimit = kDefaultPageSize,
    int draftSkip = 0,
    String? search,
  }) async {
    final cleanSearch = (search ?? '').trim();
    try {
      final query = <String, String>{
        'queueLimit': '$queueLimit',
        'queueSkip': '$queueSkip',
        'draftLimit': '$draftLimit',
        'draftSkip': '$draftSkip',
        'workspaceScope': workspaceScope,
        if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
        if (cleanSearch.isNotEmpty) 'search': cleanSearch,
      };
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/overview',
        token: token,
        query: query,
      );
      return OrchestratorOverview.fromJson(json);
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final claims = _decodeJwtPayload(token);
      final personId = claims['personId']?.toString();
      final scopeMode =
          workspaceScope.toLowerCase() == 'mine' ? 'mine' : 'all';
      final filterPid = (projectId ?? '').trim();

      final wsRes = await _loadWorkspacesDirect(serverUrl, token, personId);

      final runningWhere = _buildDirectWorkItemWhere(
        statusFilter: 'running',
        scopeMode: scopeMode,
        filterPid: filterPid,
        myProjectIds: wsRes.myProjectIds,
        workspaces: wsRes.workspaces,
        search: cleanSearch,
      );
      final queuedWhere = _buildDirectWorkItemWhere(
        statusFilter: {
          'inq': ['open', 'queued'],
        },
        scopeMode: scopeMode,
        filterPid: filterPid,
        myProjectIds: wsRes.myProjectIds,
        workspaces: wsRes.workspaces,
        search: cleanSearch,
      );
      final draftWhere = _buildDirectWorkItemWhere(
        statusFilter: {
          'inq': ['draft', 'on_hold', 'stopped'],
        },
        scopeMode: scopeMode,
        filterPid: filterPid,
        myProjectIds: wsRes.myProjectIds,
        workspaces: wsRes.workspaces,
        search: cleanSearch,
      );

      final results = await Future.wait([
        _fetchListJson(
          serverUrl,
          '/work-items',
          token: token,
          filter: {
            'where': runningWhere,
            'order': ['updatedDate DESC'],
            'limit': kDefaultPageSize,
          },
        ),
        _fetchListJson(
          serverUrl,
          '/work-items',
          token: token,
          filter: {
            'where': queuedWhere,
            'order': ['queueOrder ASC', 'occurredAt ASC', 'createdDate ASC'],
            'limit': queueLimit,
            'skip': queueSkip,
          },
        ),
        _fetchListJson(
          serverUrl,
          '/work-items',
          token: token,
          filter: {
            'where': draftWhere,
            'order': ['updatedDate DESC', 'createdDate DESC'],
            'limit': draftLimit,
            'skip': draftSkip,
          },
        ),
        _fetchCountDirect(serverUrl, token: token, where: queuedWhere),
        _fetchCountDirect(serverUrl, token: token, where: draftWhere),
      ]);

      final rawRunning = results[0] as List<Map<String, dynamic>>;
      final rawQueued = results[1] as List<Map<String, dynamic>>;
      final rawDrafts = results[2] as List<Map<String, dynamic>>;
      final queuedCountRes = results[3] as int?;
      final draftCountRes = results[4] as int?;

      Map<String, dynamic> enrich(Map<String, dynamic> raw) {
        final pid = raw['projectId']?.toString();
        return {
          ...raw,
          if (pid != null && wsRes.names.containsKey(pid))
            'workspaceName': wsRes.names[pid],
        };
      }

      // If mock/older /work-items ignores status filter, split defensively
      final runningOut = <Map<String, dynamic>>[];
      final queuedOut = <Map<String, dynamic>>[];
      final draftOut = <Map<String, dynamic>>[];

      for (final raw in rawRunning) {
        final st = (raw['status'] ?? '').toString().toLowerCase();
        if (st == 'running') runningOut.add(enrich(raw));
      }
      for (final raw in rawQueued) {
        final st = (raw['status'] ?? 'open').toString().toLowerCase();
        if (st == 'open' || st == 'queued') queuedOut.add(enrich(raw));
      }
      for (final raw in rawDrafts) {
        final st = (raw['status'] ?? '').toString().toLowerCase();
        if (st == 'draft' || st == 'on_hold' || st == 'stopped') {
          draftOut.add(enrich(raw));
        }
      }

      queuedOut.sort((a, b) {
        final cmp = _effectiveQueueOrder(a).compareTo(_effectiveQueueOrder(b));
        if (cmp != 0) return cmp;
        return (a['id'] ?? '').toString().compareTo((b['id'] ?? '').toString());
      });

      final nextQueue = <TaskItem>[];
      for (var i = 0; i < queuedOut.length && i < queueLimit; i++) {
        nextQueue.add(TaskItem.fromJson({...queuedOut[i], 'rank': queueSkip + i + 1}));
      }

      final totalQueuedCount = queuedCountRes ??
          (queueSkip + nextQueue.length + (rawQueued.length >= queueLimit ? 1 : 0));
      final totalDraftCount = draftCountRes ??
          (draftSkip + draftOut.length + (rawDrafts.length >= draftLimit ? 1 : 0));

      return OrchestratorOverview(
        maxConcurrent: 5,
        paused: false,
        hardPaused: false,
        defaultModel: 'gemini-3.8-flash-medium',
        activeCount: runningOut.length,
        totalQueuedCount: totalQueuedCount,
        draftCount: totalDraftCount,
        onlineWorkersCount: 0,
        queueSkip: queueSkip,
        queueLimit: queueLimit,
        hasMoreQueue: queueSkip + nextQueue.length < totalQueuedCount,
        draftSkip: draftSkip,
        draftLimit: draftLimit,
        hasMoreDrafts: draftSkip + draftOut.length < totalDraftCount,
        availableModels: _fallbackModels.map(ModelOption.fromJson).toList(),
        activeTasks: runningOut.map(TaskItem.fromJson).toList(),
        nextQueue: nextQueue,
        draftTasks: draftOut.take(draftLimit).map(TaskItem.fromJson).toList(),
        workspaces: wsRes.workspaces,
      );
    }
  }

  Future<List<TaskItem>> fetchHistory({
    required String serverUrl,
    required String token,
    String workspaceScope = 'mine',
    String? projectId,
    int limit = kDefaultPageSize,
    int skip = 0,
    String? search,
  }) async {
    final page = await fetchHistoryPage(
      serverUrl: serverUrl,
      token: token,
      workspaceScope: workspaceScope,
      projectId: projectId,
      limit: limit,
      skip: skip,
      search: search,
    );
    return page.items;
  }

  Future<PaginatedTasksResult> fetchHistoryPage({
    required String serverUrl,
    required String token,
    String workspaceScope = 'mine',
    String? projectId,
    int limit = kDefaultPageSize,
    int skip = 0,
    String? search,
  }) async {
    final cleanSearch = (search ?? '').trim();
    try {
      final query = <String, String>{
        'limit': '$limit',
        'skip': '$skip',
        'workspaceScope': workspaceScope,
        if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
        if (cleanSearch.isNotEmpty) 'search': cleanSearch,
      };
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/history',
        token: token,
        query: query,
      );
      final items = (json['history'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskItem.fromJson)
          .toList();
      final totalCount =
          (json['totalCount'] as num?)?.toInt() ?? (skip + items.length);
      final hasMore = json.containsKey('hasMore')
          ? json['hasMore'] == true
          : (json.containsKey('totalCount')
              ? skip + items.length < totalCount
              : items.length >= limit);
      return PaginatedTasksResult(
        items: items,
        totalCount: totalCount,
        limit: (json['limit'] as num?)?.toInt() ?? limit,
        skip: (json['skip'] as num?)?.toInt() ?? skip,
        hasMore: hasMore,
      );
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final claims = _decodeJwtPayload(token);
      final personId = claims['personId']?.toString();
      final scopeMode =
          workspaceScope.toLowerCase() == 'mine' ? 'mine' : 'all';
      final filterPid = (projectId ?? '').trim();

      final wsRes = await _loadWorkspacesDirect(serverUrl, token, personId);
      final historyWhere = _buildDirectWorkItemWhere(
        statusFilter: {
          'inq': [
            'resolved',
            'completed',
            'pending',
            'failed',
            'rejected',
            'cancelled',
            'stopped',
            'lost',
          ],
        },
        scopeMode: scopeMode,
        filterPid: filterPid,
        myProjectIds: wsRes.myProjectIds,
        workspaces: wsRes.workspaces,
        search: cleanSearch,
      );

      final results = await Future.wait([
        _fetchListJson(
          serverUrl,
          '/work-items',
          token: token,
          filter: {
            'where': historyWhere,
            'order': ['updatedDate DESC', 'createdDate DESC'],
            'limit': limit,
            'skip': skip,
          },
        ),
        _fetchCountDirect(serverUrl, token: token, where: historyWhere),
      ]);

      final rawTasks = results[0] as List<Map<String, dynamic>>;
      final totalRes = results[1] as int?;

      final out = <TaskItem>[];
      for (final raw in rawTasks) {
        final pid = raw['projectId']?.toString();
        out.add(
          TaskItem.fromJson({
            ...raw,
            if (pid != null && wsRes.names.containsKey(pid))
              'workspaceName': wsRes.names[pid],
          }),
        );
      }

      final totalCount =
          totalRes ?? (skip + out.length + (rawTasks.length >= limit ? 1 : 0));
      return PaginatedTasksResult(
        items: out,
        totalCount: totalCount,
        limit: limit,
        skip: skip,
        hasMore: skip + out.length < totalCount,
      );
    }
  }

  Future<TaskDetailResponse> fetchTaskDetails({
    required String serverUrl,
    required String token,
    required String workItemId,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}',
        token: token,
      );
      return TaskDetailResponse.fromJson(json);
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final wiFuture = _requestJson(
        'GET',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
      );
      final eventsFuture = _fetchListJson(
        serverUrl,
        '/work-item-events',
        token: token,
        filter: {
          'where': {'workItemId': workItemId},
          'order': ['sequence ASC'],
          'limit': 200,
        },
      ).catchError((_) => <Map<String, dynamic>>[]);

      final wiJson = await wiFuture;
      final eventsRaw = await eventsFuture;
      final pid = (wiJson['projectId'] ?? '').toString();
      var wsName = pid;
      if (pid.isNotEmpty) {
        try {
          final proj = await _requestJson(
            'GET',
            serverUrl,
            '/projects/${Uri.encodeComponent(pid)}',
            token: token,
          );
          final n = proj['name']?.toString();
          if (n != null && n.isNotEmpty) wsName = n;
        } catch (_) {}
      }

      final taskItem = TaskItem.fromJson({
        ...wiJson,
        'workspaceName': wsName,
      });
      return TaskDetailResponse(
        workItem: taskItem,
        workspaceName: wsName,
        aiHistory: taskItem.aiHistory,
        events: eventsRaw.map(TaskEventItem.fromJson).toList(),
        deliverables: taskItem.deliverables,
      );
    }
  }

  Future<TaskItem> createTask({
    required String serverUrl,
    required String token,
    required String projectId,
    required String title,
    required String bodyMarkdown,
    int priority = 2,
    bool pinToTop = true,
    bool startImmediately = true,
    String? preferredModel,
    List<String>? requiredLabels,
  }) async {
    try {
      final json = await _requestJson(
        'POST',
        serverUrl,
        '/admin/task-orchestrator/queue/tasks',
        token: token,
        body: {
          'projectId': projectId,
          'title': title,
          'summary': title,
          'bodyMarkdown': bodyMarkdown.isNotEmpty ? bodyMarkdown : title,
          'priority': priority,
          'pinToTop': pinToTop,
          'startImmediately': startImmediately,
          if (preferredModel != null && preferredModel.isNotEmpty)
            'preferredModel': preferredModel,
          if (requiredLabels != null && requiredLabels.isNotEmpty)
            'requiredLabels': requiredLabels,
        },
      );
      return TaskItem.fromJson(json['workItem'] as Map<String, dynamic>? ?? const {});
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final projectToken = await _acquireProjectScopedToken(
        serverUrl: serverUrl,
        token: token,
        projectId: projectId,
      );
      final queueOrder = pinToTop
          ? await _computeTopQueueOrder(serverUrl, token)
          : DateTime.now().millisecondsSinceEpoch.toDouble();
      final created = await _requestJson(
        'POST',
        serverUrl,
        '/work-items',
        token: projectToken,
        body: {
          'title': title,
          'summary': title,
          'bodyMarkdown': bodyMarkdown.isNotEmpty ? bodyMarkdown : title,
          'kind': 'task',
          'status': startImmediately ? 'queued' : 'draft',
          'priority': priority,
          'queueOrder': queueOrder,
          if (preferredModel != null && preferredModel.isNotEmpty)
            'preferredModel': preferredModel,
          if (requiredLabels != null && requiredLabels.isNotEmpty)
            'requiredLabels': requiredLabels,
        },
      );
      return TaskItem.fromJson({
        ...created,
        'projectId': created['projectId'] ?? projectId,
      });
    }
  }

  Future<void> controlTask({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String action,
    String? reason,
  }) async {
    try {
      await _requestJson(
        'POST',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/control',
        token: token,
        body: {
          'action': action,
          if (reason != null && reason.isNotEmpty) 'reason': reason,
        },
      );
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final normalized = action.trim().toLowerCase();
      late final Map<String, dynamic> patch;
      switch (normalized) {
        case 'start':
        case 'requeue':
          patch = {'status': 'queued', 'needsAttention': false};
          break;
        case 'start_top':
        case 'requeue_top':
        case 'pin_top':
          final topOrder = await _computeTopQueueOrder(serverUrl, token);
          patch = {
            'status': 'queued',
            'needsAttention': false,
            'queueOrder': topOrder,
          };
          break;
        case 'stop':
        case 'kill':
          patch = {'status': 'stopped', 'needsAttention': false};
          break;
        case 'cancel':
          patch = {'status': 'cancelled', 'needsAttention': false};
          break;
        default:
          rethrow;
      }
      await _requestJson(
        'PATCH',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
        body: patch,
      );
    }
  }

  Future<void> reorderQueue({
    required String serverUrl,
    required String token,
    required List<String> orderedWorkItemIds,
  }) async {
    try {
      await _requestJson(
        'PATCH',
        serverUrl,
        '/admin/task-orchestrator/queue/reorder',
        token: token,
        body: {'orderedWorkItemIds': orderedWorkItemIds},
      );
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      for (var i = 0; i < orderedWorkItemIds.length; i++) {
        await _requestJson(
          'PATCH',
          serverUrl,
          '/work-items/${Uri.encodeComponent(orderedWorkItemIds[i])}',
          token: token,
          body: {'queueOrder': (i + 1) * 1000},
        );
      }
    }
  }

  Future<void> updateTaskModel({
    required String serverUrl,
    required String token,
    required String workItemId,
    String? preferredModel,
  }) async {
    try {
      await _requestJson(
        'PATCH',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/model',
        token: token,
        body: {'preferredModel': preferredModel},
      );
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      await _requestJson(
        'PATCH',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
        body: {'preferredModel': preferredModel ?? ''},
      );
    }
  }

  Future<void> updateGlobalConfig({
    required String serverUrl,
    required String token,
    int? maxConcurrent,
    bool? paused,
    bool? hardPaused,
    String? defaultModel,
  }) async {
    await _requestJson(
      'PATCH',
      serverUrl,
      '/admin/task-orchestrator/config',
      token: token,
      body: {
        'maxConcurrent': ?maxConcurrent,
        'paused': ?paused,
        'hardPaused': ?hardPaused,
        'defaultModel': ?defaultModel,
      },
    );
  }

  Future<String> fetchTaskLog({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String type,
    String? runId,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/logs',
        token: token,
        query: {
          'type': type,
          if (runId != null && runId.isNotEmpty) 'runId': runId,
        },
      );
      return (json['content'] ?? '').toString();
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      return 'Live orchestrator logs are unavailable in Direct-REST fallback mode.';
    }
  }

  Future<DeliverableContent> fetchDeliverableContent({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String fileId,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/deliverables/${Uri.encodeComponent(fileId)}/content',
        token: token,
      );
      return DeliverableContent.fromJson(json);
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final wi = await _requestJson(
        'GET',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
      );
      final pid = (wi['projectId'] ?? '').toString();
      Map<String, dynamic>? matchedRef;
      for (final raw in (wi['contextRefs'] as List<dynamic>? ?? const [])) {
        if (raw is Map<String, dynamic> &&
            (raw['id']?.toString() == fileId || raw['fileId']?.toString() == fileId)) {
          matchedRef = raw;
          break;
        }
      }
      final projectToken = pid.isNotEmpty
          ? await _acquireProjectScopedToken(
              serverUrl: serverUrl,
              token: token,
              projectId: pid,
            )
          : token;
      final dlJson = await _requestJson(
        'GET',
        serverUrl,
        '/file-management/download-private-project-file-by-id/${Uri.encodeComponent(fileId)}',
        token: projectToken,
      );
      final downloadUrl = (dlJson['downloadUrl'] ?? '').toString();
      if (downloadUrl.isEmpty) {
        throw RapiderApiException('Deliverable download URL not available.');
      }
      final fileRes = await _client.get(Uri.parse(downloadUrl));
      if (fileRes.statusCode < 200 || fileRes.statusCode >= 300) {
        throw RapiderApiException(
          'Failed to download deliverable (HTTP ${fileRes.statusCode}).',
          statusCode: fileRes.statusCode,
        );
      }
      final bytes = fileRes.bodyBytes;
      final fileName =
          (matchedRef?['name'] ?? matchedRef?['fileName'] ?? fileId).toString();
      final ext = (matchedRef?['extension']?.toString() ??
              (fileName.contains('.') ? fileName.split('.').last : ''))
          .toLowerCase();
      final mimeType =
          (matchedRef?['mimeType'] ?? fileRes.headers['content-type'] ?? 'application/octet-stream')
              .toString();
      String? textContent;
      if (const {'txt', 'md', 'markdown', 'html', 'htm', 'json', 'csv', 'log', 'yaml', 'yml'}
              .contains(ext) ||
          mimeType.startsWith('text/') ||
          mimeType.contains('json')) {
        textContent = utf8.decode(bytes, allowMalformed: true);
      }
      return DeliverableContent(
        id: fileId,
        fileName: fileName,
        mimeType: mimeType,
        extension: ext,
        size: bytes.length,
        contentBase64: base64Encode(bytes),
        textContent: textContent,
      );
    }
  }

  Future<String> _ensureWorkspaceTaskOutputsFolder({
    required String serverUrl,
    required String projectToken,
  }) async {
    final folders = await _fetchListJson(
      serverUrl,
      '/project-folders',
      token: projectToken,
    );
    for (final f in folders) {
      if (f['isDeleted'] == true) continue;
      final name = (f['name'] ?? '').toString().trim().toLowerCase();
      final id = f['id']?.toString();
      if (name == 'task outputs' && id != null && id.isNotEmpty) {
        return id;
      }
    }

    String? rootId;
    for (final f in folders) {
      final parent = f['parentFolderId']?.toString();
      final id = f['id']?.toString();
      if ((parent == null || parent.isEmpty) && id != null && id.isNotEmpty) {
        rootId = id;
        break;
      }
    }
    rootId ??= folders
        .map((f) => f['id']?.toString())
        .where((id) => id != null && id.isNotEmpty)
        .firstOrNull;

    if (rootId == null || rootId.isEmpty) {
      final rootRes = await _requestJson(
        'GET',
        serverUrl,
        '/project-folders/get-root-folder',
        token: projectToken,
      );
      rootId = rootRes['id']?.toString();
    }
    if (rootId == null || rootId.isEmpty) {
      throw RapiderApiException(
        'Workspace has no root ProjectFolder available for attaching files.',
      );
    }

    try {
      final created = await _requestJson(
        'POST',
        serverUrl,
        '/project-folders',
        token: projectToken,
        body: {
          'name': 'Task Outputs',
          'parentFolderId': rootId,
          'isPublic': false,
        },
      );
      final createdId = created['id']?.toString();
      if (createdId != null && createdId.isNotEmpty) return createdId;
    } catch (_) {}
    return rootId;
  }

  Future<List<TaskArtifact>> attachFilesToTask({
    required String serverUrl,
    required String token,
    required String workItemId,
    required List<PendingAttachmentFile> files,
    String? projectId,
  }) async {
    if (files.isEmpty) return const [];
    try {
      final json = await _requestJson(
        'POST',
        serverUrl,
        '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/deliverables',
        token: token,
        body: {
          'attachToWorkItem': true,
          if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
          'files': files
              .map(
                (f) => {
                  'fileName': f.fileName,
                  'mimeType': f.mimeType,
                  'contentBase64': f.contentBase64,
                },
              )
              .toList(),
        },
      );
      return (json['attachedFiles'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskArtifact.fromJson)
          .toList();
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      final wi = await _requestJson(
        'GET',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
      );
      final targetProjectId = (wi['projectId'] ?? projectId ?? '').toString();
      if (targetProjectId.isEmpty) {
        throw RapiderApiException('Unable to resolve target Workspace for attachment.');
      }
      final projectToken = await _acquireProjectScopedToken(
        serverUrl: serverUrl,
        token: token,
        projectId: targetProjectId,
      );
      final folderId = await _ensureWorkspaceTaskOutputsFolder(
        serverUrl: serverUrl,
        projectToken: projectToken,
      );

      final uri = _buildUri(
        serverUrl,
        '/project-files/upload-files/${Uri.encodeComponent(folderId)}',
      );
      final req = http.MultipartRequest('POST', uri);
      req.headers['Authorization'] = projectToken;
      req.headers['Accept'] = 'application/json';
      final titles = <String>[];
      final metadata = <List<Map<String, String>>>[];
      for (final f in files) {
        req.files.add(
          http.MultipartFile.fromBytes(
            'files',
            f.bytes,
            filename: f.fileName,
            contentType: MediaType.parse(f.mimeType),
          ),
        );
        titles.add(f.fileName);
        metadata.add([
          {'key': 'workItemId', 'value': workItemId},
          {'key': 'generatedBy', 'value': 'task-manager'},
        ]);
      }
      req.fields['content'] = jsonEncode({
        'titles': titles,
        'metadata': metadata,
      });

      final streamed = await _client.send(req);
      final uploadRes = await http.Response.fromStream(streamed);
      if (uploadRes.statusCode < 200 || uploadRes.statusCode >= 300) {
        throw RapiderApiException(
          'Failed to upload attachment(s) (HTTP ${uploadRes.statusCode}).',
          statusCode: uploadRes.statusCode,
        );
      }

      final decodedUpload = jsonDecode(uploadRes.body);
      final uploadedList = decodedUpload is List
          ? decodedUpload.whereType<Map<String, dynamic>>().toList()
          : decodedUpload is Map<String, dynamic>
              ? [decodedUpload]
              : <Map<String, dynamic>>[];

      final newRefs = <Map<String, dynamic>>[];
      for (var i = 0; i < files.length; i++) {
        final f = files[i];
        final pf = i < uploadedList.length ? uploadedList[i] : const <String, dynamic>{};
        final pfId = pf['id']?.toString();
        final ext = f.fileName.contains('.')
            ? f.fileName.split('.').last.toLowerCase()
            : '';
        newRefs.add({
          'type': 'projectFile',
          'role': 'deliverable',
          if (pfId != null && pfId.isNotEmpty) 'id': pfId,
          if (pfId != null && pfId.isNotEmpty) 'fileId': pfId,
          'name': (pf['name'] ?? pf['title'] ?? f.fileName).toString(),
          if (ext.isNotEmpty) 'extension': ext,
          'mimeType': f.mimeType,
          if (pf['path'] != null) 'path': pf['path'],
          'size': f.size,
        });
      }

      final existingRefs = (wi['contextRefs'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .toList();
      final merged = <Map<String, dynamic>>[];
      final seenKeys = <String>{};
      for (final ref in [...existingRefs, ...newRefs]) {
        final key = (ref['id'] ?? ref['fileId'] ?? ref['path'] ?? ref['name'] ?? '')
            .toString();
        if (key.isEmpty || seenKeys.add(key)) {
          merged.add(ref);
        }
      }

      await _requestJson(
        'PATCH',
        serverUrl,
        '/work-items/${Uri.encodeComponent(workItemId)}',
        token: token,
        body: {'contextRefs': merged},
      );

      try {
        await _requestJson(
          'POST',
          serverUrl,
          '/work-item-events',
          token: projectToken,
          body: {
            'workItemId': workItemId,
            'eventType': 'deliverables_attached',
            'data': {
              'attachedFiles': newRefs,
              'actorName': 'Task Manager',
            },
          },
        );
      } catch (_) {}

      return newRefs.map(TaskArtifact.fromJson).toList();
    }
  }

  Future<List<WorkerNode>> fetchWorkers({
    required String serverUrl,
    required String token,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/workers',
        token: token,
      );
      return (json['workers'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(WorkerNode.fromJson)
          .toList();
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      return const [];
    }
  }

  Future<void> setWorkerDrain({
    required String serverUrl,
    required String token,
    required String workerId,
    required bool draining,
  }) async {
    await _requestJson(
      'POST',
      serverUrl,
      '/admin/task-orchestrator/workers/${Uri.encodeComponent(workerId)}/drain',
      token: token,
      body: {'draining': draining},
    );
  }

  Future<List<OutboxNotification>> fetchNotificationOutbox({
    required String serverUrl,
    required String token,
    int limit = 30,
  }) async {
    try {
      final json = await _requestJson(
        'GET',
        serverUrl,
        '/admin/task-orchestrator/notifications/outbox',
        token: token,
        query: {'limit': '$limit'},
      );
      return (json['notifications'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(OutboxNotification.fromJson)
          .toList();
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
      return const [];
    }
  }

  Future<void> registerDeviceToken({
    required String serverUrl,
    required String token,
    required String deviceToken,
    required String platform,
    String? deviceName,
  }) async {
    try {
      await _requestJson(
        'POST',
        serverUrl,
        '/admin/task-orchestrator/devices/register',
        token: token,
        body: {
          'token': deviceToken,
          'platform': platform,
          if (deviceName != null && deviceName.isNotEmpty) 'deviceName': deviceName,
        },
      );
    } on RapiderApiException catch (e) {
      if (!_shouldFallbackToDirectRest(e)) rethrow;
    }
  }
}
