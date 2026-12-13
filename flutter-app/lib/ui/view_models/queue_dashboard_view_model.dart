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

  OrchestratorOverview? _overview;
  OrchestratorOverview? get overview => _overview;

  List<TaskItem> _history = const [];
  List<TaskItem> get history => _history;

  List<TaskItem> get allKnownTasks {
    final map = <String, TaskItem>{};
    for (final list in [
      _overview?.activeTasks ?? const <TaskItem>[],
      _overview?.nextQueue ?? const <TaskItem>[],
      _overview?.draftTasks ?? const <TaskItem>[],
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
  String get searchQuery => _searchQuery;

  bool _isLoading = false;
  bool get isLoading => _isLoading;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  String? _serverUrl;
  String? _token;
  Timer? _pollTimer;

  void attachSession({required String? serverUrl, required String? token}) {
    final changed = _serverUrl != serverUrl || _token != token;
    _serverUrl = serverUrl;
    _token = token;
    if (_serverUrl == null || _token == null || _token!.isEmpty) {
      _pollTimer?.cancel();
      _pollTimer = null;
      _overview = null;
      _history = const [];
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
    final list = _overview?.nextQueue ?? const [];
    return _filterBySearch(list);
  }

  List<TaskItem> get filteredDrafts {
    final list = _overview?.draftTasks ?? const [];
    return _filterBySearch(list);
  }

  List<TaskItem> get filteredHistory => _filterBySearch(_history);

  List<TaskItem> _filterBySearch(List<TaskItem> source) {
    final q = _searchQuery.trim().toLowerCase();
    if (q.isEmpty) return source;
    return source.where((t) {
      final hay = [
        t.title,
        t.summary ?? '',
        t.workspaceName ?? '',
        t.status,
        t.preferredModel ?? '',
        t.id,
      ].join(' ').toLowerCase();
      return hay.contains(q);
    }).toList();
  }

  bool get hasActiveFilters => _searchQuery.trim().isNotEmpty;

  Future<void> refresh({bool silent = false}) async {
    if (_serverUrl == null || _token == null || _token!.isEmpty) return;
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
        ),
        _repository.getHistory(
          serverUrl: _serverUrl!,
          token: _token!,
          workspaceScope: 'all',
          projectId: selectedProjectId,
        ),
      ]);
      _overview = results[0] as OrchestratorOverview;
      _history = results[1] as List<TaskItem>;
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

  void setAllWorkspacesMode() {
    if (_workspaceFilterMode == 'all') return;
    _workspaceFilterMode = 'all';
    _repository.saveWorkspaceFilterPrefs(
      mode: 'all',
      workspaceId: _rememberedProjectId,
      workspaceName: _rememberedProjectName,
    );
    refresh();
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
    refresh();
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
    refresh();
  }

  void setSearchQuery(String query) {
    _searchQuery = query;
    notifyListeners();
  }

  void clearAllFilters() {
    _searchQuery = '';
    notifyListeners();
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
    super.dispose();
  }
}
