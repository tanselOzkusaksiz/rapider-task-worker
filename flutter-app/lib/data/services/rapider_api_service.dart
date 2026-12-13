import 'dart:convert';
import 'package:http/http.dart' as http;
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

  final http.Client _client;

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
    final json = await _requestJson(
      'GET',
      serverUrl,
      '/admin/task-orchestrator/me',
      token: token,
    );
    return AdminProfile.fromJson(json);
  }

  Future<OrchestratorOverview> fetchOverview({
    required String serverUrl,
    required String token,
    String workspaceScope = 'mine',
    String? projectId,
    int queueLimit = 50,
  }) async {
    final query = <String, String>{
      'queueLimit': '$queueLimit',
      'workspaceScope': workspaceScope,
      if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
    };
    final json = await _requestJson(
      'GET',
      serverUrl,
      '/admin/task-orchestrator/overview',
      token: token,
      query: query,
    );
    return OrchestratorOverview.fromJson(json);
  }

  Future<List<TaskItem>> fetchHistory({
    required String serverUrl,
    required String token,
    String workspaceScope = 'mine',
    String? projectId,
    int limit = 30,
  }) async {
    final query = <String, String>{
      'limit': '$limit',
      'workspaceScope': workspaceScope,
      if (projectId != null && projectId.isNotEmpty) 'projectId': projectId,
    };
    final json = await _requestJson(
      'GET',
      serverUrl,
      '/admin/task-orchestrator/history',
      token: token,
      query: query,
    );
    return (json['history'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(TaskItem.fromJson)
        .toList();
  }

  Future<TaskDetailResponse> fetchTaskDetails({
    required String serverUrl,
    required String token,
    required String workItemId,
  }) async {
    final json = await _requestJson(
      'GET',
      serverUrl,
      '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}',
      token: token,
    );
    return TaskDetailResponse.fromJson(json);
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
  }

  Future<void> controlTask({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String action,
    String? reason,
  }) async {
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
  }

  Future<void> reorderQueue({
    required String serverUrl,
    required String token,
    required List<String> orderedWorkItemIds,
  }) async {
    await _requestJson(
      'PATCH',
      serverUrl,
      '/admin/task-orchestrator/queue/reorder',
      token: token,
      body: {'orderedWorkItemIds': orderedWorkItemIds},
    );
  }

  Future<void> updateTaskModel({
    required String serverUrl,
    required String token,
    required String workItemId,
    String? preferredModel,
  }) async {
    await _requestJson(
      'PATCH',
      serverUrl,
      '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/model',
      token: token,
      body: {'preferredModel': preferredModel},
    );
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
  }

  Future<DeliverableContent> fetchDeliverableContent({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String fileId,
  }) async {
    final json = await _requestJson(
      'GET',
      serverUrl,
      '/admin/task-orchestrator/tasks/${Uri.encodeComponent(workItemId)}/deliverables/${Uri.encodeComponent(fileId)}/content',
      token: token,
    );
    return DeliverableContent.fromJson(json);
  }

  Future<List<WorkerNode>> fetchWorkers({
    required String serverUrl,
    required String token,
  }) async {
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
  }

  Future<void> registerDeviceToken({
    required String serverUrl,
    required String token,
    required String deviceToken,
    required String platform,
    String? deviceName,
  }) async {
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
  }
}
