import 'dart:convert';
import 'dart:typed_data';

String guessMimeTypeFromFileName(String fileName) {
  final lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return 'text/markdown';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return 'text/html';
  }
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text/plain';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

class PendingAttachmentFile {
  const PendingAttachmentFile({
    required this.fileName,
    required this.mimeType,
    required this.bytes,
  });

  final String fileName;
  final String mimeType;
  final Uint8List bytes;

  int get size => bytes.length;
  String get contentBase64 => base64Encode(bytes);
}

class AdminProfile {
  const AdminProfile({
    required this.userId,
    required this.username,
    this.personId,
    this.personFullName,
    this.scopes = const [],
  });

  final String userId;
  final String username;
  final String? personId;
  final String? personFullName;
  final List<String> scopes;

  String get displayName =>
      (personFullName != null && personFullName!.trim().isNotEmpty)
          ? personFullName!.trim()
          : username;

  factory AdminProfile.fromJson(Map<String, dynamic> json) {
    return AdminProfile(
      userId: (json['userId'] ?? '').toString(),
      username: (json['username'] ?? '').toString(),
      personId: json['personId']?.toString(),
      personFullName: json['personFullName']?.toString(),
      scopes: (json['scopes'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
    );
  }
}

class WorkspaceInfo {
  const WorkspaceInfo({
    required this.id,
    required this.name,
    this.key,
    this.isMember = false,
  });

  final String id;
  final String name;
  final String? key;
  final bool isMember;

  factory WorkspaceInfo.fromJson(Map<String, dynamic> json) {
    return WorkspaceInfo(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? json['id'] ?? '').toString(),
      key: json['key']?.toString(),
      isMember: json['isMember'] == true,
    );
  }
}

class ModelOption {
  const ModelOption({required this.id, required this.label});

  final String id;
  final String label;

  factory ModelOption.fromJson(Map<String, dynamic> json) {
    return ModelOption(
      id: (json['id'] ?? '').toString(),
      label: (json['label'] ?? json['id'] ?? '').toString(),
    );
  }
}

class AiHistoryEntry {
  const AiHistoryEntry({
    required this.index,
    required this.timestamp,
    required this.elapsedSeconds,
    required this.phase,
    required this.activityState,
    required this.summary,
    this.eventUuid,
    this.lastObservedAction,
    this.recentToolCalls = const [],
    this.filesTouched = const [],
    this.outputLinesDelta = 0,
    this.idleSeconds = 0,
  });

  final int index;
  final String? eventUuid;
  final String timestamp;
  final int elapsedSeconds;
  final String phase;
  final String activityState; // active | idle | possibly_stuck
  final String summary;
  final String? lastObservedAction;
  final List<String> recentToolCalls;
  final List<String> filesTouched;
  final int outputLinesDelta;
  final int idleSeconds;

  bool get isPossiblyStuck => activityState == 'possibly_stuck';

  factory AiHistoryEntry.fromJson(Map<String, dynamic> json) {
    return AiHistoryEntry(
      index: (json['index'] as num?)?.toInt() ?? 1,
      eventUuid: json['eventUuid']?.toString(),
      timestamp: (json['timestamp'] ?? '').toString(),
      elapsedSeconds: (json['elapsedSeconds'] as num?)?.toInt() ?? 0,
      phase: (json['phase'] ?? 'running').toString(),
      activityState: (json['activityState'] ?? 'active').toString(),
      summary: (json['summary'] ?? '').toString(),
      lastObservedAction: json['lastObservedAction']?.toString(),
      recentToolCalls: (json['recentToolCalls'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      filesTouched: (json['filesTouched'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      outputLinesDelta: (json['outputLinesDelta'] as num?)?.toInt() ?? 0,
      idleSeconds: (json['idleSeconds'] as num?)?.toInt() ?? 0,
    );
  }
}

class TaskArtifact {
  const TaskArtifact({
    required this.name,
    this.id,
    this.mimeType,
    this.extension,
    this.path,
    this.url,
    this.size,
  });

  final String? id;
  final String name;
  final String? mimeType;
  final String? extension;
  final String? path;
  final String? url;
  final int? size;

  factory TaskArtifact.fromJson(Map<String, dynamic> json) {
    final name =
        (json['name'] ?? json['fileName'] ?? json['title'] ?? json['id'] ?? 'Artifact')
            .toString();
    String? ext = json['extension']?.toString();
    if ((ext == null || ext.isEmpty) && name.contains('.')) {
      ext = name.split('.').last.toLowerCase();
    }
    return TaskArtifact(
      id: (json['id'] ?? json['fileId'])?.toString(),
      name: name,
      mimeType: json['mimeType']?.toString() ?? json['type']?.toString(),
      extension: ext,
      path: json['path']?.toString(),
      url: json['url']?.toString(),
      size: (json['size'] as num?)?.toInt(),
    );
  }
}

class TaskAttempt {
  const TaskAttempt({
    required this.id,
    required this.workItemId,
    required this.projectId,
    required this.status,
    required this.workerId,
    this.attemptNo = 1,
    this.workerPlatform,
    this.workerPid,
    this.resolvedModel,
    this.logTail,
    this.resultSummary,
    this.errorReason,
    this.startedAt,
    this.finishedAt,
    this.durationMs,
    this.isStuckSuspected = false,
    this.aiHistory = const [],
    this.attachedFiles = const [],
    this.pushedBranches = const [],
  });

  final String id;
  final String workItemId;
  final String projectId;
  final String status;
  final String workerId;
  final int attemptNo;
  final String? workerPlatform;
  final int? workerPid;
  final String? resolvedModel;
  final String? logTail;
  final String? resultSummary;
  final String? errorReason;
  final String? startedAt;
  final String? finishedAt;
  final int? durationMs;
  final bool isStuckSuspected;
  final List<AiHistoryEntry> aiHistory;
  final List<TaskArtifact> attachedFiles;
  final List<String> pushedBranches;

  factory TaskAttempt.fromJson(Map<String, dynamic> json) {
    final branchesRaw = json['pushedBranches'] as List<dynamic>? ?? const [];
    final branches = branchesRaw
        .map((b) => b is Map ? (b['branch'] ?? '').toString() : b.toString())
        .where((s) => s.isNotEmpty)
        .toList();
    return TaskAttempt(
      id: (json['id'] ?? '').toString(),
      workItemId: (json['workItemId'] ?? '').toString(),
      projectId: (json['projectId'] ?? '').toString(),
      status: (json['status'] ?? 'claimed').toString(),
      workerId: (json['workerId'] ?? '').toString(),
      attemptNo: (json['attemptNo'] as num?)?.toInt() ?? 1,
      workerPlatform: json['workerPlatform']?.toString(),
      workerPid: (json['workerPid'] as num?)?.toInt(),
      resolvedModel: json['resolvedModel']?.toString(),
      logTail: json['logTail']?.toString(),
      resultSummary: json['resultSummary']?.toString(),
      errorReason: json['errorReason']?.toString(),
      startedAt: json['startedAt']?.toString(),
      finishedAt: json['finishedAt']?.toString(),
      durationMs: (json['durationMs'] as num?)?.toInt(),
      isStuckSuspected: json['isStuckSuspected'] == true,
      aiHistory: (json['aiHistory'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(AiHistoryEntry.fromJson)
          .toList(),
      attachedFiles: (json['attachedFiles'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskArtifact.fromJson)
          .toList(),
      pushedBranches: branches,
    );
  }
}

class TaskItem {
  const TaskItem({
    required this.id,
    required this.projectId,
    required this.title,
    required this.status,
    this.workspaceName,
    this.summary,
    this.bodyMarkdown,
    this.outcome,
    this.priority = 2,
    this.rank,
    this.queueOrder,
    this.preferredModel,
    this.requiredLabels = const [],
    this.timeoutSeconds,
    this.attemptCount = 0,
    this.needsAttention = false,
    this.createdDate,
    this.occurredAt,
    this.updatedDate,
    this.execution,
    this.aiHistory = const [],
    this.deliverables = const [],
  });

  final String id;
  final String projectId;
  final String title;
  final String status;
  final String? workspaceName;
  final String? summary;
  final String? bodyMarkdown;
  final String? outcome;
  final int priority;
  final int? rank;
  final double? queueOrder;
  final String? preferredModel;
  final List<String> requiredLabels;
  final int? timeoutSeconds;
  final int attemptCount;
  final bool needsAttention;
  final String? createdDate;
  final String? occurredAt;
  final String? updatedDate;
  final TaskAttempt? execution;
  final List<AiHistoryEntry> aiHistory;
  final List<TaskArtifact> deliverables;

  bool get isDraftOrStopped =>
      const {'draft', 'on_hold', 'stopped'}.contains(status.toLowerCase());
  bool get isQueued => const {'open', 'queued'}.contains(status.toLowerCase());
  bool get isRunning => status.toLowerCase() == 'running';
  bool get isLost => status.toLowerCase() == 'lost';

  AiHistoryEntry? get latestAiHistoryEntry {
    final list =
        (execution?.aiHistory.isNotEmpty == true ? execution!.aiHistory : aiHistory);
    return list.isNotEmpty ? list.last : null;
  }

  factory TaskItem.fromJson(Map<String, dynamic> json) {
    final execRaw = json['execution'] ?? json['lastExecution'];
    final exec = execRaw is Map<String, dynamic> ? TaskAttempt.fromJson(execRaw) : null;
    final contextRefs = (json['contextRefs'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(TaskArtifact.fromJson)
        .toList();
    return TaskItem(
      id: (json['id'] ?? '').toString(),
      projectId: (json['projectId'] ?? '').toString(),
      title: (json['title'] ?? 'Untitled Task').toString(),
      status: (json['status'] ?? 'open').toString(),
      workspaceName: json['workspaceName']?.toString(),
      summary: json['summary']?.toString(),
      bodyMarkdown: json['bodyMarkdown']?.toString(),
      outcome: json['outcome']?.toString(),
      priority: (json['priority'] as num?)?.toInt() ?? 2,
      rank: (json['rank'] as num?)?.toInt(),
      queueOrder: (json['queueOrder'] as num?)?.toDouble(),
      preferredModel: json['preferredModel']?.toString(),
      requiredLabels: (json['requiredLabels'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      timeoutSeconds: (json['timeoutSeconds'] as num?)?.toInt(),
      attemptCount: (json['attemptCount'] as num?)?.toInt() ?? 0,
      needsAttention: json['needsAttention'] == true,
      createdDate: json['createdDate']?.toString(),
      occurredAt: json['occurredAt']?.toString(),
      updatedDate: json['updatedDate']?.toString(),
      execution: exec,
      aiHistory: (json['aiHistory'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(AiHistoryEntry.fromJson)
          .toList(),
      deliverables: contextRefs.isNotEmpty ? contextRefs : (exec?.attachedFiles ?? const []),
    );
  }
}

class TaskEventItem {
  const TaskEventItem({
    required this.id,
    required this.eventType,
    required this.message,
    this.actorName,
    this.createdDate,
    this.isAiHistory = false,
  });

  final String id;
  final String eventType;
  final String message;
  final String? actorName;
  final String? createdDate;
  final bool isAiHistory;

  factory TaskEventItem.fromJson(Map<String, dynamic> json) {
    final data = json['data'] is Map<String, dynamic>
        ? json['data'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final msg = (data['bodyMarkdown'] ??
            data['message'] ??
            data['reason'] ??
            data['status'] ??
            json['eventType'] ??
            '')
        .toString();
    return TaskEventItem(
      id: (json['id'] ?? '').toString(),
      eventType: (json['eventType'] ?? 'event').toString(),
      message: msg,
      actorName: data['actorName']?.toString(),
      createdDate: (data['updatedAt'] ?? json['createdDate'])?.toString(),
      isAiHistory: data['isAiHistory'] == true,
    );
  }
}

class TaskDetailResponse {
  const TaskDetailResponse({
    required this.workItem,
    required this.workspaceName,
    this.activeExecution,
    this.attempts = const [],
    this.aiHistory = const [],
    this.events = const [],
    this.deliverables = const [],
  });

  final TaskItem workItem;
  final String workspaceName;
  final TaskAttempt? activeExecution;
  final List<TaskAttempt> attempts;
  final List<AiHistoryEntry> aiHistory;
  final List<TaskEventItem> events;
  final List<TaskArtifact> deliverables;

  factory TaskDetailResponse.fromJson(Map<String, dynamic> json) {
    final wiJson = json['workItem'] as Map<String, dynamic>? ?? const {};
    return TaskDetailResponse(
      workItem: TaskItem.fromJson(wiJson),
      workspaceName: (json['workspaceName'] ?? wiJson['projectId'] ?? '').toString(),
      activeExecution: json['activeExecution'] is Map<String, dynamic>
          ? TaskAttempt.fromJson(json['activeExecution'] as Map<String, dynamic>)
          : null,
      attempts: (json['attempts'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskAttempt.fromJson)
          .toList(),
      aiHistory: (json['aiHistory'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(AiHistoryEntry.fromJson)
          .toList(),
      events: (json['events'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskEventItem.fromJson)
          .toList(),
      deliverables: (json['deliverables'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskArtifact.fromJson)
          .toList(),
    );
  }
}

class WorkerNode {
  const WorkerNode({
    required this.workerId,
    required this.hostname,
    required this.platform,
    required this.status,
    this.pid = 0,
    this.activeCount = 0,
    this.maxConcurrency = 5,
    this.draining = false,
    this.labels = const [],
    this.defaultModelObserved,
    this.lastHeartbeatAt,
    this.activeWorkItemIds = const [],
  });

  final String workerId;
  final String hostname;
  final String platform;
  final String status;
  final int pid;
  final int activeCount;
  final int maxConcurrency;
  final bool draining;
  final List<String> labels;
  final String? defaultModelObserved;
  final String? lastHeartbeatAt;
  final List<String> activeWorkItemIds;

  factory WorkerNode.fromJson(Map<String, dynamic> json) {
    return WorkerNode(
      workerId: (json['workerId'] ?? '').toString(),
      hostname: (json['hostname'] ?? 'localhost').toString(),
      platform: (json['platform'] ?? 'unknown').toString(),
      status: (json['status'] ?? 'offline').toString(),
      pid: (json['pid'] as num?)?.toInt() ?? 0,
      activeCount: (json['activeCount'] as num?)?.toInt() ?? 0,
      maxConcurrency: (json['maxConcurrency'] as num?)?.toInt() ??
          (json['maxConcurrentObserved'] as num?)?.toInt() ??
          5,
      draining: json['draining'] == true,
      labels: (json['labels'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      defaultModelObserved: json['defaultModelObserved']?.toString(),
      lastHeartbeatAt: json['lastHeartbeatAt']?.toString(),
      activeWorkItemIds: (json['activeWorkItemIds'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
    );
  }
}

class OutboxNotification {
  const OutboxNotification({
    required this.id,
    required this.workItemId,
    required this.eventType,
    required this.status,
    required this.title,
    required this.body,
    required this.deepLink,
    required this.createdAt,
  });

  final String id;
  final String workItemId;
  final String eventType;
  final String status;
  final String title;
  final String body;
  final String deepLink;
  final String createdAt;

  factory OutboxNotification.fromJson(Map<String, dynamic> json) {
    return OutboxNotification(
      id: (json['id'] ?? '').toString(),
      workItemId: (json['workItemId'] ?? '').toString(),
      eventType: (json['eventType'] ?? '').toString(),
      status: (json['status'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      body: (json['body'] ?? '').toString(),
      deepLink: (json['deepLink'] ?? '').toString(),
      createdAt: (json['createdAt'] ?? '').toString(),
    );
  }
}

class DeliverableContent {
  const DeliverableContent({
    required this.id,
    required this.fileName,
    required this.mimeType,
    required this.extension,
    required this.size,
    required this.contentBase64,
    this.textContent,
  });

  final String id;
  final String fileName;
  final String mimeType;
  final String extension;
  final int size;
  final String contentBase64;
  final String? textContent;

  factory DeliverableContent.fromJson(Map<String, dynamic> json) {
    return DeliverableContent(
      id: (json['id'] ?? '').toString(),
      fileName: (json['fileName'] ?? 'file').toString(),
      mimeType: (json['mimeType'] ?? 'application/octet-stream').toString(),
      extension: (json['extension'] ?? '').toString(),
      size: (json['size'] as num?)?.toInt() ?? 0,
      contentBase64: (json['contentBase64'] ?? '').toString(),
      textContent: json['textContent']?.toString(),
    );
  }
}

class PaginatedTasksResult {
  const PaginatedTasksResult({
    required this.items,
    required this.totalCount,
    required this.limit,
    required this.skip,
    required this.hasMore,
  });

  final List<TaskItem> items;
  final int totalCount;
  final int limit;
  final int skip;
  final bool hasMore;
}

class OrchestratorOverview {
  const OrchestratorOverview({
    required this.maxConcurrent,
    required this.paused,
    required this.hardPaused,
    required this.defaultModel,
    required this.activeCount,
    required this.totalQueuedCount,
    required this.draftCount,
    required this.onlineWorkersCount,
    this.queueSkip = 0,
    this.queueLimit = 20,
    this.hasMoreQueue = false,
    this.draftSkip = 0,
    this.draftLimit = 20,
    this.hasMoreDrafts = false,
    this.availableModels = const [],
    this.workers = const [],
    this.activeTasks = const [],
    this.nextQueue = const [],
    this.draftTasks = const [],
    this.workspaces = const [],
  });

  final int maxConcurrent;
  final bool paused;
  final bool hardPaused;
  final String defaultModel;
  final int activeCount;
  final int totalQueuedCount;
  final int draftCount;
  final int onlineWorkersCount;
  final int queueSkip;
  final int queueLimit;
  final bool hasMoreQueue;
  final int draftSkip;
  final int draftLimit;
  final bool hasMoreDrafts;
  final List<ModelOption> availableModels;
  final List<WorkerNode> workers;
  final List<TaskItem> activeTasks;
  final List<TaskItem> nextQueue;
  final List<TaskItem> draftTasks;
  final List<WorkspaceInfo> workspaces;

  factory OrchestratorOverview.fromJson(Map<String, dynamic> json) {
    final stateJson = json['state'] as Map<String, dynamic>? ?? const {};
    final metricsJson = json['metrics'] as Map<String, dynamic>? ?? const {};
    final qPag = json['queuePagination'] as Map<String, dynamic>?;
    final dPag = json['draftPagination'] as Map<String, dynamic>?;
    final parsedNextQueue = (json['nextQueue'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(TaskItem.fromJson)
        .toList();
    final parsedDrafts = (json['draftTasks'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(TaskItem.fromJson)
        .toList();
    final totalQueuedCount = (qPag?['totalCount'] as num?)?.toInt() ??
        (metricsJson['totalQueuedCount'] as num?)?.toInt() ??
        parsedNextQueue.length;
    final draftCount = (dPag?['totalCount'] as num?)?.toInt() ??
        (metricsJson['draftCount'] as num?)?.toInt() ??
        parsedDrafts.length;
    final qSkip = (qPag?['skip'] as num?)?.toInt() ?? 0;
    final qLimit = (qPag?['limit'] as num?)?.toInt() ?? 20;
    final dSkip = (dPag?['skip'] as num?)?.toInt() ?? 0;
    final dLimit = (dPag?['limit'] as num?)?.toInt() ?? 20;

    return OrchestratorOverview(
      maxConcurrent: (metricsJson['maxConcurrent'] as num?)?.toInt() ??
          (stateJson['maxConcurrent'] as num?)?.toInt() ??
          5,
      paused: stateJson['paused'] == true,
      hardPaused: stateJson['hardPaused'] == true,
      defaultModel:
          (stateJson['defaultModel'] ?? 'gemini-3.8-flash-medium').toString(),
      activeCount: (metricsJson['activeCount'] as num?)?.toInt() ?? 0,
      totalQueuedCount: totalQueuedCount,
      draftCount: draftCount,
      onlineWorkersCount:
          (metricsJson['onlineWorkersCount'] as num?)?.toInt() ?? 0,
      queueSkip: qSkip,
      queueLimit: qLimit,
      hasMoreQueue: qPag != null
          ? qPag['hasMore'] == true
          : (qSkip + parsedNextQueue.length < totalQueuedCount),
      draftSkip: dSkip,
      draftLimit: dLimit,
      hasMoreDrafts: dPag != null
          ? dPag['hasMore'] == true
          : (dSkip + parsedDrafts.length < draftCount),
      availableModels: (json['availableModels'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(ModelOption.fromJson)
          .toList(),
      workers: (stateJson['workers'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(WorkerNode.fromJson)
          .toList(),
      activeTasks: (json['activeTasks'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TaskItem.fromJson)
          .toList(),
      nextQueue: parsedNextQueue,
      draftTasks: parsedDrafts,
      workspaces: (json['workspaces'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(WorkspaceInfo.fromJson)
          .toList(),
    );
  }
}
