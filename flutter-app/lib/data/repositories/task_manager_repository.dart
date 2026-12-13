import 'package:shared_preferences/shared_preferences.dart';
import '../../config/app_environment.dart';
import '../models/orchestrator_models.dart';
import '../services/rapider_api_service.dart';

class TaskManagerRepository {
  TaskManagerRepository({RapiderApiService? apiService})
      : _api = apiService ?? RapiderApiService();

  final RapiderApiService _api;

  static const _kLegacyServerUrlKey = 'rapider_server_url';
  static const _kCustomServerUrlKey = 'rapider_custom_server_url';
  static const _kTokenKey = 'rapider_admin_jwt';
  static const _kScopeKey = 'rapider_workspace_scope';
  static const _kWorkspaceModeKey = 'rapider_workspace_filter_mode';
  static const _kSelectedWorkspaceIdKey = 'rapider_selected_workspace_id';
  static const _kSelectedWorkspaceNameKey = 'rapider_selected_workspace_name';
  static String get defaultServerUrl => AppEnvironment.envServerUrl;

  Future<({String serverUrl, String? customServerUrl, String? token, String workspaceScope})>
      loadSessionPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    if (prefs.containsKey(_kLegacyServerUrlKey)) {
      await prefs.remove(_kLegacyServerUrlKey);
    }
    final rawCustom = prefs.getString(_kCustomServerUrlKey);
    final customUrl = (rawCustom != null && rawCustom.trim().isNotEmpty)
        ? AppEnvironment.normalizeServerUrl(rawCustom)
        : null;
    return (
      serverUrl: customUrl ?? defaultServerUrl,
      customServerUrl: customUrl,
      token: prefs.getString(_kTokenKey),
      workspaceScope: prefs.getString(_kScopeKey) ?? 'mine',
    );
  }

  Future<void> saveSessionPrefs({
    String? token,
    String? workspaceScope,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    if (token == null) {
      await prefs.remove(_kTokenKey);
    } else {
      await prefs.setString(_kTokenKey, token);
    }
    if (workspaceScope != null) {
      await prefs.setString(_kScopeKey, workspaceScope);
    }
  }

  Future<String> saveServerUrlSetting(String? customUrl) async {
    final prefs = await SharedPreferences.getInstance();
    final normalized = customUrl == null ? '' : AppEnvironment.normalizeServerUrl(customUrl);
    if (normalized.isEmpty || normalized == defaultServerUrl) {
      await prefs.remove(_kCustomServerUrlKey);
      return defaultServerUrl;
    }
    await prefs.setString(_kCustomServerUrlKey, normalized);
    return normalized;
  }

  Future<({String mode, String? workspaceId, String? workspaceName})>
      loadWorkspaceFilterPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    final rawMode = prefs.getString(_kWorkspaceModeKey) ?? 'all';
    final wsId = prefs.getString(_kSelectedWorkspaceIdKey);
    final wsName = prefs.getString(_kSelectedWorkspaceNameKey);
    final effectiveMode =
        (rawMode == 'selected' && wsId != null && wsId.trim().isNotEmpty)
            ? 'selected'
            : 'all';
    return (
      mode: effectiveMode,
      workspaceId: (wsId != null && wsId.trim().isNotEmpty) ? wsId.trim() : null,
      workspaceName:
          (wsName != null && wsName.trim().isNotEmpty) ? wsName.trim() : null,
    );
  }

  Future<void> saveWorkspaceFilterPrefs({
    required String mode,
    String? workspaceId,
    String? workspaceName,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kWorkspaceModeKey, mode);
    if (workspaceId != null && workspaceId.trim().isNotEmpty) {
      await prefs.setString(_kSelectedWorkspaceIdKey, workspaceId.trim());
    }
    if (workspaceName != null && workspaceName.trim().isNotEmpty) {
      await prefs.setString(_kSelectedWorkspaceNameKey, workspaceName.trim());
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
    await saveSessionPrefs(token: res.token);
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
    int queueLimit = RapiderApiService.kDefaultPageSize,
    int queueSkip = 0,
    int draftLimit = RapiderApiService.kDefaultPageSize,
    int draftSkip = 0,
    String? search,
  }) =>
      _api.fetchOverview(
        serverUrl: serverUrl,
        token: token,
        workspaceScope: workspaceScope,
        projectId: projectId,
        queueLimit: queueLimit,
        queueSkip: queueSkip,
        draftLimit: draftLimit,
        draftSkip: draftSkip,
        search: search,
      );

  Future<List<TaskItem>> getHistory({
    required String serverUrl,
    required String token,
    required String workspaceScope,
    String? projectId,
    int limit = RapiderApiService.kDefaultPageSize,
    int skip = 0,
    String? search,
  }) =>
      _api.fetchHistory(
        serverUrl: serverUrl,
        token: token,
        workspaceScope: workspaceScope,
        projectId: projectId,
        limit: limit,
        skip: skip,
        search: search,
      );

  Future<PaginatedTasksResult> getHistoryPage({
    required String serverUrl,
    required String token,
    required String workspaceScope,
    String? projectId,
    int limit = RapiderApiService.kDefaultPageSize,
    int skip = 0,
    String? search,
  }) =>
      _api.fetchHistoryPage(
        serverUrl: serverUrl,
        token: token,
        workspaceScope: workspaceScope,
        projectId: projectId,
        limit: limit,
        skip: skip,
        search: search,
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

  Future<List<TaskArtifact>> attachFilesToTask({
    required String serverUrl,
    required String token,
    required String workItemId,
    required List<PendingAttachmentFile> files,
    String? projectId,
  }) =>
      _api.attachFilesToTask(
        serverUrl: serverUrl,
        token: token,
        workItemId: workItemId,
        files: files,
        projectId: projectId,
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
