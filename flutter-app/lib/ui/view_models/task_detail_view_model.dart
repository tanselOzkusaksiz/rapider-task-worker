import 'dart:async';
import 'package:flutter/foundation.dart';
import '../../data/models/orchestrator_models.dart';
import '../../data/repositories/task_manager_repository.dart';

class TaskDetailViewModel extends ChangeNotifier {
  TaskDetailViewModel({required TaskManagerRepository repository})
      : _repository = repository;

  final TaskManagerRepository _repository;

  String? _serverUrl;
  String? _token;
  String? _selectedWorkItemId;
  String? get selectedWorkItemId => _selectedWorkItemId;

  String? _selectedAttemptId;
  String? get selectedAttemptId => _selectedAttemptId;

  TaskDetailResponse? _detail;
  TaskDetailResponse? get detail => _detail;

  bool _isLoading = false;
  bool get isLoading => _isLoading;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  final Map<String, DeliverableContent> _artifactCache = {};
  final Map<String, String> _logCache = {};
  Timer? _autoRefreshTimer;

  void attachSession({required String? serverUrl, required String? token}) {
    _serverUrl = serverUrl;
    _token = token;
    if (_serverUrl == null || _token == null || _token!.isEmpty) {
      clearSelection();
    }
  }

  void clearSelection() {
    _autoRefreshTimer?.cancel();
    _autoRefreshTimer = null;
    _selectedWorkItemId = null;
    _selectedAttemptId = null;
    _detail = null;
    _errorMessage = null;
    notifyListeners();
  }

  Future<void> selectTask(String workItemId) async {
    _selectedWorkItemId = workItemId;
    _selectedAttemptId = null;
    _logCache.clear();
    await refresh();
    _syncAutoRefresh();
  }

  void selectAttempt(String? runId) {
    _selectedAttemptId = runId;
    _logCache.clear();
    notifyListeners();
  }

  TaskAttempt? get activeAttempt {
    final attempts = _detail?.attempts ?? const [];
    if (attempts.isEmpty) return _detail?.activeExecution;
    if (_selectedAttemptId != null) {
      for (final a in attempts) {
        if (a.id == _selectedAttemptId) return a;
      }
    }
    return attempts.first;
  }

  List<AiHistoryEntry> get aiHistory {
    final att = activeAttempt;
    if (att != null && att.aiHistory.isNotEmpty) {
      return att.aiHistory;
    }
    return _detail?.aiHistory ?? const [];
  }

  bool get isPossiblyStuck {
    if (activeAttempt?.isStuckSuspected == true) return true;
    final list = aiHistory;
    return list.isNotEmpty && list.last.isPossiblyStuck;
  }

  bool get isFollowingLive =>
      _detail != null &&
      (_detail!.workItem.isRunning || _detail!.workItem.isQueued);

  Future<void> refresh({bool silent = false}) async {
    if (_serverUrl == null ||
        _token == null ||
        _selectedWorkItemId == null ||
        _selectedWorkItemId!.isEmpty) {
      return;
    }
    if (!silent) {
      _isLoading = true;
      _errorMessage = null;
      notifyListeners();
    }
    try {
      _detail = await _repository.getTaskDetails(
        serverUrl: _serverUrl!,
        token: _token!,
        workItemId: _selectedWorkItemId!,
      );
      if (_selectedAttemptId == null && _detail!.attempts.isNotEmpty) {
        _selectedAttemptId = _detail!.attempts.first.id;
      }
      _errorMessage = null;
      _syncAutoRefresh();
    } catch (err) {
      if (!silent) _errorMessage = err.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<DeliverableContent> loadDeliverablePreview(String fileId) async {
    if (_artifactCache.containsKey(fileId)) {
      return _artifactCache[fileId]!;
    }
    final content = await _repository.getDeliverableContent(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: _selectedWorkItemId!,
      fileId: fileId,
    );
    _artifactCache[fileId] = content;
    return content;
  }

  Future<List<TaskArtifact>> attachFilesToCurrentTask(
    List<PendingAttachmentFile> files,
  ) async {
    if (_serverUrl == null ||
        _token == null ||
        _selectedWorkItemId == null ||
        files.isEmpty) {
      return const [];
    }
    final attached = await _repository.attachFilesToTask(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: _selectedWorkItemId!,
      files: files,
      projectId: _detail?.workItem.projectId,
    );
    await refresh(silent: true);
    return attached;
  }

  Future<String> loadExecutionLog(String type, {bool forceRefresh = false}) async {
    final key = '${_selectedAttemptId ?? 'latest'}:$type';
    if (!forceRefresh && _logCache.containsKey(key)) {
      return _logCache[key]!;
    }
    final content = await _repository.getTaskLog(
      serverUrl: _serverUrl!,
      token: _token!,
      workItemId: _selectedWorkItemId!,
      type: type,
      runId: _selectedAttemptId,
    );
    _logCache[key] = content;
    return content;
  }

  void _syncAutoRefresh() {
    _autoRefreshTimer?.cancel();
    final item = _detail?.workItem;
    if (item != null && (item.isRunning || item.isQueued)) {
      _autoRefreshTimer = Timer.periodic(const Duration(seconds: 2), (_) {
        refresh(silent: true);
      });
    }
  }

  @override
  void dispose() {
    _autoRefreshTimer?.cancel();
    super.dispose();
  }
}
