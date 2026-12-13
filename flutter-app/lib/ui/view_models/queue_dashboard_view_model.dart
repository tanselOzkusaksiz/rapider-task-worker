import 'dart:async';
import 'package:flutter/foundation.dart';
import '../../data/models/orchestrator_models.dart';
import '../../data/repositories/task_manager_repository.dart';

class QueueDashboardViewModel extends ChangeNotifier {
  QueueDashboardViewModel({
    required TaskManagerRepository repository,
    this.onTaskMutated,
  }) : _repository = repository;

  final TaskManagerRepository _repository;
  final void Function(String workItemId)? onTaskMutated;

  static const int pageSize = 20;

  OrchestratorOverview? _overview;
  OrchestratorOverview? get overview => _overview;

  List<TaskItem> _queuedTasks = const [];
  int _totalQueuedCount = 0;
  bool _hasMoreQueue = false;
  bool _isLoadingMoreQueue = false;
  int get totalQueuedCount => _totalQueuedCount;
  bool get hasMoreQueue => _hasMoreQueue;
  bool get isLoadingMoreQueue => _isLoadingMoreQueue;

  List<TaskItem> _draftTasks = const [];
  int _totalDraftCount = 0;
  bool _hasMoreDrafts = false;
  bool _isLoadingMoreDrafts = false;
  int get totalDraftCount => _totalDraftCount;
  bool get hasMoreDrafts => _hasMoreDrafts;
  bool get isLoadingMoreDrafts => _isLoadingMoreDrafts;

  List<TaskItem> _history = const [];
  List<TaskItem> get history => _history;
  int _totalHistoryCount = 0;
  bool _hasMoreHistory = false;
  bool _isLoadingMoreHistory = false;
  int get totalHistoryCount => _totalHistoryCount;
  bool get hasMoreHistory => _hasMoreHistory;
  bool get isLoadingMoreHistory => _isLoadingMoreHistory;

  List<TaskItem> get allKnownTasks {
    final map = <String, TaskItem>{};
    for (final list in [
      _overview?.activeTasks ?? const <TaskItem>[],
      _queuedTasks,
      _draftTasks,
      _history,
    ]) {
      for (final t in list) {
        if (t.id.isNotEmpty) map.putIfAbsent(t.id, () => t);
      }
    }
    return map.values.toList();
  }

  String _workspaceFilterMode = 'all';
  String? _rememberedProjectId;
  String? _rememberedProjectName;

  String get workspaceScope => 'all';
  bool get isSelectedWorkspaceMode =>
      _workspaceFilterMode == 'selected' &&
      _rememberedProjectId != null &&
      _rememberedProjectId!.isNotEmpty;
  String? get selectedProjectId =>
      isSelectedWorkspaceMode ? _rememberedProjectId : null;
  String? get rememberedProjectId => _rememberedProjectId;
  List<WorkspaceInfo> get allWorkspaces => _overview?.workspaces ?? const [];

  WorkspaceInfo? get rememberedWorkspace {
    final id = _rememberedProjectId;
    if (id == null || id.isEmpty) return null;
    for (final w in allWorkspaces) {
      if (w.id == id) return w;
    }
    return null;
  }

  String get rememberedWorkspaceLabel {
    final match = rememberedWorkspace;
    if (match != null && match.name.trim().isNotEmpty) return match.name;
    if (_rememberedProjectName != null && _rememberedProjectName!.trim().isNotEmpty) {
      return _rememberedProjectName!;
    }
    return 'Select a Workspace';
  }

  String _searchQuery = '';
  String _appliedSearchQuery = '';
  String get searchQuery => _searchQuery;

  bool _isLoading = false;
  bool get isLoading => _isLoading;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  String? _serverUrl;
  String? _token;
  Timer? _pollTimer;
  Timer? _searchDebounceTimer;
  int _queryGeneration = 0;

  void attachSession({required String? serverUrl, required String? token}) {
    final changed = _serverUrl != serverUrl || _token != token;
    _serverUrl = serverUrl;
    _token = token;
    if (_serverUrl == null || _token == null || _token!.isEmpty) {
      _pollTimer?.cancel();
      _pollTimer = null;
      _searchDebounceTimer?.cancel();
      _searchDebounceTimer = null;
      _overview = null;
      _queuedTasks = const [];
      _draftTasks = const [];
      _history = const [];
      _totalQueuedCount = 0;
      _totalDraftCount = 0;
      _totalHistoryCount = 0;
      _hasMoreQueue = false;
      _hasMoreDrafts = false;
      _hasMoreHistory = false;
      return;
    }
    if (changed) {
      _initSessionAndRefresh();
    }
  }

  Future<void> _initSessionAndRefresh() async {
    final prefs = await _repository.loadWorkspaceFilterPrefs();
    _workspaceFilterMode = prefs.mode;
    _rememberedProjectId = prefs.workspaceId;
    _rememberedProjectName = prefs.workspaceName;
    await refresh();
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      refresh(silent: true);
    });
  }

  static final RegExp _uuidPattern = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  String resolveWorkspaceName(String projectId, [String? rawName]) {
    final trimmed = (rawName ?? '').trim();
    if (trimmed.isNotEmpty && !_uuidPattern.hasMatch(trimmed)) {
      return trimmed;
    }
    for (final w in allWorkspaces) {
      if (w.id == projectId && w.name.trim().isNotEmpty) {
        return w.name.trim();
      }
    }
    if (_rememberedProjectId == projectId &&
        _rememberedProjectName != null &&
        _rememberedProjectName!.trim().isNotEmpty) {
      return _rememberedProjectName!.trim();
    }
    return 'Workspace';
  }

  List<WorkspaceInfo> get scopedWorkspaces => allWorkspaces;

  List<TaskItem> get filteredQueue {
    if (_appliedSearchQuery == _searchQuery.trim()) return _queuedTasks;
    return _filterBySearch(_queuedTasks);
  }

  List<TaskItem> get filteredDrafts {
    if (_appliedSearchQuery == _searchQuery.trim()) return _draftTasks;
    return _filterBySearch(_draftTasks);
  }

  List<TaskItem> get filteredHistory {
    if (_appliedSearchQuery == _searchQuery.trim()) return _history;
    return _filterBySearch(_history);
  }

  List<TaskItem> _filterBySearch(List<TaskItem> source) {
    final q = _searchQuery.trim().toLowerCase();
    if (q.isEmpty) return source;
    return source.where((t) {
      final hay = [
        t.title,
        t.summary ?? '',
        resolveWorkspaceName(t.projectId, t.workspaceName),
        t.status,
        t.preferredModel ?? '',
        t.id,
      ].join(' ').toLowerCase();
      return hay.contains(q);
    }).toList();
  }

  bool get hasActiveFilters => _searchQuery.trim().isNotEmpty;

  List<TaskItem> _mergePageOneWithLoadedTail({
    required List<TaskItem> freshPageOne,
    required List<TaskItem> existingAll,
    required Set<String> excludeIds,
  }) {
    if (existingAll.length <= pageSize) return freshPageOne;
    final seen = <String>{for (final t in freshPageOne) t.id};
    final merged = <TaskItem>[...freshPageOne];
    for (var i = pageSize; i < existingAll.length; i++) {
      final t = existingAll[i];
      if (!seen.contains(t.id) && !excludeIds.contains(t.id)) {
        seen.add(t.id);
        merged.add(t);
      }
    }
    return merged;
  }

  Future<void> refresh({bool silent = false, bool resetPagination = false}) async {
    if (_serverUrl == null || _token == null || _token!.isEmpty) return;
    if (resetPagination) _queryGeneration++;
    final gen = _queryGeneration;
    final currentSearch = _searchQuery.trim();
    if (!silent) {
      _isLoading = true;
      _errorMessage = null;
      notifyListeners();
    }
    try {
      final results = await Future.wait([
        _repository.getOverview(
          serverUrl: _serverUrl!,
          token: _token!,
          workspaceScope: 'all',
          projectId: selectedProjectId,
          queueLimit: pageSize,
          queueSkip: 0,
          draftLimit: pageSize,
          draftSkip: 0,
          search: currentSearch,
        ),
        _repository.getHistoryPage(
          serverUrl: _serverUrl!,
          token: _token!,
          workspaceScope: 'all',
          projectId: selectedProjectId,
          limit: pageSize,
          skip: 0,
          search: currentSearch,
        ),
      ]);
      if (gen != _queryGeneration) return;
      final ov = results[0] as OrchestratorOverview;
      final histPage = results[1] as PaginatedTasksResult;

      _overview = ov;
      _appliedSearchQuery = currentSearch;

      final activeIds = <String>{for (final t in ov.activeTasks) t.id};
      final histIds = <String>{for (final t in histPage.items) t.id};

      if (!silent || resetPagination) {
        _queuedTasks = ov.nextQueue;
        _draftTasks = ov.draftTasks;
        _history = histPage.items;
      } else {
        _queuedTasks = _mergePageOneWithLoadedTail(
          freshPageOne: ov.nextQueue,
          existingAll: _queuedTasks,
          excludeIds: {...activeIds, ...histIds},
        );
        _draftTasks = _mergePageOneWithLoadedTail(
          freshPageOne: ov.draftTasks,
          existingAll: _draftTasks,
          excludeIds: {...activeIds, ...histIds},
        );
        _history = _mergePageOneWithLoadedTail(
          freshPageOne: histPage.items,
          existingAll: _history,
          excludeIds: activeIds,
        );
      }

      _totalQueuedCount = ov.totalQueuedCount;
      _hasMoreQueue = ov.hasMoreQueue && _queuedTasks.length < _totalQueuedCount;
      _totalDraftCount = ov.draftCount;
      _hasMoreDrafts = ov.hasMoreDrafts && _draftTasks.length < _totalDraftCount;
      _totalHistoryCount = histPage.totalCount;
      _hasMoreHistory = histPage.hasMore && _history.length < _totalHistoryCount;

      if (_rememberedProjectId != null) {
        final match = rememberedWorkspace;
        if (match != null && match.name.trim().isNotEmpty) {
          _rememberedProjectName = match.name;
        }
      }
      _errorMessage = null;
    } catch (err) {
      if (!silent) _errorMessage = err.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<void> loadMoreQueue() async {
    if (_serverUrl == null ||
        _token == null ||
        _isLoadingMoreQueue ||
        !_hasMoreQueue) {
      return;
    }
    final gen = _queryGeneration;
    _isLoadingMoreQueue = true;
    notifyListeners();
    try {
      final ov = await _repository.getOverview(
        serverUrl: _serverUrl!,
        token: _token!,
        workspaceScope: 'all',
        projectId: selectedProjectId,
        queueLimit: pageSize,
        queueSkip: _queuedTasks.length,
        draftLimit: 1,
        draftSkip: 0,
        search: _appliedSearchQuery,
      );
      if (gen != _queryGeneration) return;
      final existingIds = <String>{for (final t in _queuedTasks) t.id};
      final next = <TaskItem>[..._queuedTasks];
      for (final t in ov.nextQueue) {
        if (!existingIds.contains(t.id)) {
          existingIds.add(t.id);
          next.add(t);
        }
      }
      _queuedTasks = next;
      _totalQueuedCount = ov.totalQueuedCount;
      _hasMoreQueue = ov.hasMoreQueue && _queuedTasks.length < _totalQueuedCount;
    } catch (err) {
      _errorMessage = err.toString();
    } finally {
      _isLoadingMoreQueue = false;
      notifyListeners();
    }
  }

  Future<void> loadMoreDrafts() async {
    if (_serverUrl == null ||
        _token == null ||
        _isLoadingMoreDrafts ||
        !_hasMoreDrafts) {
      return;
    }
    final gen = _queryGeneration;
    _isLoadingMoreDrafts = true;
    notifyListeners();
    try {
      final ov = await _repository.getOverview(
        serverUrl: _serverUrl!,
        token: _token!,
        workspaceScope: 'all',
        projectId: selectedProjectId,
        queueLimit: 1,
        queueSkip: 0,
        draftLimit: pageSize,
        draftSkip: _draftTasks.length,
        search: _appliedSearchQuery,
      );
      if (gen != _queryGeneration) return;
      final existingIds = <String>{for (final t in _draftTasks) t.id};
      final next = <TaskItem>[..._draftTasks];
      for (final t in ov.draftTasks) {
        if (!existingIds.contains(t.id)) {
          existingIds.add(t.id);
          next.add(t);
        }
      }
      _draftTasks = next;
      _totalDraftCount = ov.draftCount;
      _hasMoreDrafts = ov.hasMoreDrafts && _draftTasks.length < _totalDraftCount;
    } catch (err) {
      _errorMessage = err.toString();
    } finally {
      _isLoadingMoreDrafts = false;
      notifyListeners();
    }
  }

  Future<void> loadMoreHistory() async {
    if (_serverUrl == null ||
        _token == null ||
        _isLoadingMoreHistory ||
        !_hasMoreHistory) {
      return;
    }
    final gen = _queryGeneration;
    _isLoadingMoreHistory = true;
    notifyListeners();
    try {
      final page = await _repository.getHistoryPage(
        serverUrl: _serverUrl!,
        token: _token!,
        workspaceScope: 'all',
        projectId: selectedProjectId,
        limit: pageSize,
        skip: _history.length,
        search: _appliedSearchQuery,
      );
      if (gen != _queryGeneration) return;
      final existingIds = <String>{for (final t in _history) t.id};
      final next = <TaskItem>[..._history];
      for (final t in page.items) {
        if (!existingIds.contains(t.id)) {
          existingIds.add(t.id);
          next.add(t);
        }
      }
      _history = next;
      _totalHistoryCount = page.totalCount;
      _hasMoreHistory = page.hasMore && _history.length < _totalHistoryCount;
    } catch (err) {
      _errorMessage = err.toString();
    } finally {
      _isLoadingMoreHistory = false;
      notifyListeners();
    }
  }

  void setAllWorkspacesMode() {
    if (_workspaceFilterMode == 'all') return;
    _workspaceFilterMode = 'all';
    _repository.saveWorkspaceFilterPrefs(
      mode: 'all',
      workspaceId: _rememberedProjectId,
      workspaceName: _rememberedProjectName,
    );
    refresh(resetPagination: true);
  }

  void activateSelectedWorkspaceMode() {
    if (_rememberedProjectId == null || _rememberedProjectId!.isEmpty) return;
    if (_workspaceFilterMode == 'selected') return;
    _workspaceFilterMode = 'selected';
    _repository.saveWorkspaceFilterPrefs(
      mode: 'selected',
      workspaceId: _rememberedProjectId,
      workspaceName: _rememberedProjectName,
    );
    refresh(resetPagination: true);
  }

  void selectWorkspace(WorkspaceInfo workspace) {
    _rememberedProjectId = workspace.id;
    _rememberedProjectName = workspace.name;
    _workspaceFilterMode = 'selected';
    _repository.saveWorkspaceFilterPrefs(
      mode: 'selected',
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    );
    refresh(resetPagination: true);
  }

  void setSearchQuery(String query) {
    if (_searchQuery == query) return;
    _searchQuery = query;
    notifyListeners();
    _searchDebounceTimer?.cancel();
    if (query.trim().isEmpty) {
      refresh(resetPagination: true);
      return;
    }
    _searchDebounceTimer = Timer(const Duration(milliseconds: 300), () {
      refresh(resetPagination: true);
    });
  }

  void clearAllFilters() {
    _searchDebounceTimer?.cancel();
    _searchQuery = '';
    notifyListeners();
    refresh(resetPagination: true);
  }

  Future<TaskItem?> createTask({
    required String projectId,
    required String title,
    required String bodyMarkdown,
    int priority = 2,
    bool pinToTop = true,
    bool startImmediately = true,
    String? preferredModel,
    List<String>? requiredLabels,
  }) async {
    if (_serverUrl == null || _token == null) return null;
    final created = await _repository.createTask(
      serverUrl: _serverUrl!,
      token: _token!,
      projectId: projectId,
      title: title,
      bodyMarkdown: bodyMarkdown,
      priority: priority,
      pinToTop: pinToTop,
      startImmediately: startImmediately,
      preferredModel: preferredModel,
      requiredLabels: requiredLabels,
    );
    await refresh(silent: true);
    return created;
  }

  Future<List<TaskArtifact>> attachFilesToTask({
    required String workItemId,
    required List<PendingAttachmentFile> files,
    String? projectId,
  }) async {
    if (_serverUrl == null || _token == null || files.isEmpty) return const [];
    final attached = await _repository.attachFilesToTask(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: workItemId,
      files: files,
      projectId: projectId,
    );
    await refresh(silent: true);
    onTaskMutated?.call(workItemId);
    return attached;
  }

  Future<void> controlTask(String workItemId, String action) async {
    if (_serverUrl == null || _token == null) return;
    await _repository.controlTask(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: workItemId,
      action: action,
    );
    await refresh(silent: true);
    onTaskMutated?.call(workItemId);
  }

  Future<void> reorderQueueItem(int oldIndex, int newIndex) async {
    if (_serverUrl == null || _token == null || _overview == null) return;
    final current = List<TaskItem>.from(_overview!.nextQueue);
    if (oldIndex < 0 || oldIndex >= current.length) return;
    if (newIndex < 0 || newIndex >= current.length) return;
    final moved = current.removeAt(oldIndex);
    current.insert(newIndex, moved);

    await _repository.reorderQueue(
      serverUrl: _serverUrl!,
      token: _token!,
      orderedIds: current.map((e) => e.id).toList(),
    );
    await refresh(silent: true);
  }

  Future<void> updateTaskModel(String workItemId, String? preferredModel) async {
    if (_serverUrl == null || _token == null) return;
    await _repository.updateTaskModel(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: workItemId,
      preferredModel: preferredModel,
    );
    await refresh(silent: true);
  }

  Future<void> updateGlobalConfig({
    int? maxConcurrent,
    bool? paused,
    bool? hardPaused,
    String? defaultModel,
  }) async {
    if (_serverUrl == null || _token == null) return;
    await _repository.updateGlobalConfig(
      serverUrl: _serverUrl!,
      token: _token!,
      maxConcurrent: maxConcurrent,
      paused: paused,
      hardPaused: hardPaused,
      defaultModel: defaultModel,
    );
    await refresh(silent: true);
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _searchDebounceTimer?.cancel();
    super.dispose();
  }
}
