import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/orchestrator_models.dart';
import '../services/rapider_api_service.dart';

class TaskManagerRepository {
  TaskManagerRepository({RapiderApiService? apiService})
      : _api = apiService ?? RapiderApiService();

  final RapiderApiService _api;

  static const _kServerUrlKey = 'rapider_server_url';
  static const _kTokenKey = 'rapider_admin_jwt';
  static const _kScopeKey = 'rapider_workspace_scope';
  static String get defaultServerUrl {
    if (kIsWeb) {
      final origin = Uri.base.origin;
      if (origin.isNotEmpty && origin != 'null' && !origin.startsWith('file:')) {
        return '$origin/api';
      }
    }
    return 'http://localhost:8081';
  }

  Future<({String serverUrl, String? token, String workspaceScope})>
      loadSessionPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    return (
      serverUrl: prefs.getString(_kServerUrlKey) ?? defaultServerUrl,
      token: prefs.getString(_kTokenKey),
      workspaceScope: prefs.getString(_kScopeKey) ?? 'mine',
    );
  }

  Future<void> saveSessionPrefs({
    required String serverUrl,
    String? token,
    String? workspaceScope,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kServerUrlKey, serverUrl);
    if (token == null) {
      await prefs.remove(_kTokenKey);
    } else {
      await prefs.setString(_kTokenKey, token);
    }
    if (workspaceScope != null) {
      await prefs.setString(_kScopeKey, workspaceScope);
    }
  }

  Future<({String token, AdminProfile profile})> signIn({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    final res = await _api.signIn(
      serverUrl: serverUrl,
      username: username,
      password: password,
    );
    await saveSessionPrefs(serverUrl: serverUrl, token: res.token);
    return res;
  }

  Future<AdminProfile> verifySession({
    required String serverUrl,
    required String token,
  }) =>
      _api.verifyAdminMe(serverUrl: serverUrl, token: token);

  Future<OrchestratorOverview> getOverview({
    required String serverUrl,
    required String token,
    required String workspaceScope,
    String? projectId,
  }) =>
      _api.fetchOverview(
        serverUrl: serverUrl,
        token: token,
        workspaceScope: workspaceScope,
        projectId: projectId,
      );

  Future<List<TaskItem>> getHistory({
    required String serverUrl,
    required String token,
    required String workspaceScope,
    String? projectId,
  }) =>
      _api.fetchHistory(
        serverUrl: serverUrl,
        token: token,
        workspaceScope: workspaceScope,
        projectId: projectId,
      );

  Future<TaskDetailResponse> getTaskDetails({
    required String serverUrl,
    required String token,
    required String workItemId,
  }) =>
      _api.fetchTaskDetails(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
      );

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
  }) =>
      _api.createTask(
        serverUrl: serverUrl,
        token: token,
        projectId: projectId,
        title: title,
        bodyMarkdown: bodyMarkdown,
        priority: priority,
        pinToTop: pinToTop,
        startImmediately: startImmediately,
        preferredModel: preferredModel,
        requiredLabels: requiredLabels,
      );

  Future<void> controlTask({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String action,
    String? reason,
  }) =>
      _api.controlTask(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
        action: action,
        reason: reason,
      );

  Future<void> reorderQueue({
    required String serverUrl,
    required String token,
    required List<String> orderedIds,
  }) =>
      _api.reorderQueue(
        serverUrl: serverUrl,
        token: token,
        orderedWorkItemIds: orderedIds,
      );

  Future<void> updateTaskModel({
    required String serverUrl,
    required String token,
    required String workItemId,
    String? preferredModel,
  }) =>
      _api.updateTaskModel(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
        preferredModel: preferredModel,
      );

  Future<void> updateGlobalConfig({
    required String serverUrl,
    required String token,
    int? maxConcurrent,
    bool? paused,
    bool? hardPaused,
    String? defaultModel,
  }) =>
      _api.updateGlobalConfig(
        serverUrl: serverUrl,
        token: token,
        maxConcurrent: maxConcurrent,
        paused: paused,
        hardPaused: hardPaused,
        defaultModel: defaultModel,
      );

  Future<String> getTaskLog({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String type,
    String? runId,
  }) =>
      _api.fetchTaskLog(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
        type: type,
        runId: runId,
      );

  Future<DeliverableContent> getDeliverableContent({
    required String serverUrl,
    required String token,
    required String workItemId,
    required String fileId,
  }) =>
      _api.fetchDeliverableContent(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
        fileId: fileId,
      );

  Future<List<WorkerNode>> getWorkers({
    required String serverUrl,
    required String token,
  }) =>
      _api.fetchWorkers(serverUrl: serverUrl, token: token);

  Future<void> setWorkerDrain({
    required String serverUrl,
    required String token,
    required String workerId,
    required bool draining,
  }) =>
      _api.setWorkerDrain(
        serverUrl: serverUrl,
        token: token,
        workerId: workerId,
        draining: draining,
      );

  Future<List<OutboxNotification>> getNotificationOutbox({
    required String serverUrl,
    required String token,
  }) =>
      _api.fetchNotificationOutbox(serverUrl: serverUrl, token: token);

  Future<void> registerDeviceToken({
    required String serverUrl,
    required String token,
    required String deviceToken,
    required String platform,
    String? deviceName,
  }) =>
      _api.registerDeviceToken(
        serverUrl: serverUrl,
        token: token,
        deviceToken: deviceToken,
        platform: platform,
        deviceName: deviceName,
      );
}
