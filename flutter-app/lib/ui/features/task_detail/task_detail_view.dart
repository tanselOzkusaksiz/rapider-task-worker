import 'dart:convert';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../../utils/artifact_downloader.dart';
import '../../core/app_theme.dart';
import '../../core/task_markdown_view.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../../view_models/task_detail_view_model.dart';
import 'reattach_artifact_dialog.dart';
import 'task_action_confirm_dialog.dart';

class TaskDetailView extends StatefulWidget {
  const TaskDetailView({
    super.key,
    required this.detailViewModel,
    required this.dashboardViewModel,
    this.showCloseButton = false,
    this.onClose,
    this.canToggleFullDetail = false,
    this.isFullDetail = false,
    this.onToggleFullDetail,
    this.onShowFullList,
  });

  final TaskDetailViewModel detailViewModel;
  final QueueDashboardViewModel dashboardViewModel;
  final bool showCloseButton;
  final VoidCallback? onClose;
  final bool canToggleFullDetail;
  final bool isFullDetail;
  final VoidCallback? onToggleFullDetail;
  final VoidCallback? onShowFullList;

  @override
  State<TaskDetailView> createState() => _TaskDetailViewState();
}

class _TaskDetailViewState extends State<TaskDetailView> {
  String _selectedLogType = 'tail';
  String? _loadedLogContent;
  bool _loadingLog = false;
  String? _lastObservedTaskId;
  String? _lastObservedAttemptId;

  @override
  void initState() {
    super.initState();
    _lastObservedTaskId = widget.detailViewModel.selectedWorkItemId;
    _lastObservedAttemptId = widget.detailViewModel.selectedAttemptId;
    widget.detailViewModel.addListener(_handleDetailChanged);
  }

  @override
  void dispose() {
    widget.detailViewModel.removeListener(_handleDetailChanged);
    super.dispose();
  }

  void _handleDetailChanged() {
    final nextTaskId = widget.detailViewModel.selectedWorkItemId;
    final nextAttemptId = widget.detailViewModel.selectedAttemptId;
    if (nextTaskId != _lastObservedTaskId || nextAttemptId != _lastObservedAttemptId) {
      _lastObservedTaskId = nextTaskId;
      _lastObservedAttemptId = nextAttemptId;
      if (mounted) {
        setState(() {
          _loadedLogContent = null;
          _selectedLogType = 'tail';
        });
      }
    }
  }

  Future<void> _fetchLog(String type) async {
    setState(() {
      _selectedLogType = type;
      _loadingLog = true;
    });
    try {
      final text = await widget.detailViewModel.loadExecutionLog(type, forceRefresh: true);
      if (mounted) setState(() => _loadedLogContent = text);
    } catch (err) {
      if (mounted) setState(() => _loadedLogContent = 'Failed to load $type: $err');
    } finally {
      if (mounted) setState(() => _loadingLog = false);
    }
  }

  bool _attachingFile = false;

  Future<void> _copyText(String text, String label) async {
    try {
      await Clipboard.setData(ClipboardData(text: text));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Copied $label to clipboard.'),
          duration: const Duration(seconds: 2),
        ),
      );
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not copy $label: $err')),
      );
    }
  }

  Future<void> _downloadArtifact(
    TaskArtifact artifact, {
    BuildContext? anchorContext,
  }) async {
    if (artifact.id == null || artifact.id!.isEmpty) {
      if (artifact.url != null && artifact.url!.isNotEmpty) {
        await launchUrl(Uri.parse(artifact.url!));
      }
      return;
    }
    Rect? shareOrigin;
    final box = (anchorContext ?? context).findRenderObject() as RenderBox?;
    if (box != null && box.hasSize) {
      shareOrigin = box.localToGlobal(Offset.zero) & box.size;
    }
    try {
      final content =
          await widget.detailViewModel.loadDeliverablePreview(artifact.id!);
      final Uint8List bytes = content.contentBase64.isNotEmpty
          ? base64Decode(content.contentBase64)
          : Uint8List.fromList(utf8.encode(content.textContent ?? ''));
      final fileName =
          content.fileName.isNotEmpty ? content.fileName : artifact.name;
      final mime = content.mimeType.isNotEmpty
          ? content.mimeType
          : guessMimeTypeFromFileName(fileName);
      final statusMsg = await saveOrShareArtifact(
        fileName: fileName,
        mimeType: mime,
        bytes: bytes,
        shareOrigin: shareOrigin,
      );
      if (statusMsg != null && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(statusMsg)),
        );
      }
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Download failed: $err')),
        );
      }
    }
  }

  Future<void> _reattachArtifact(TaskArtifact artifact) async {
    final detail = widget.detailViewModel.detail;
    if (detail == null) return;
    await ReattachArtifactDialog.show(
      context,
      artifact: artifact,
      sourceWorkItemId: detail.workItem.id,
      sourceProjectId: detail.workItem.projectId,
      detailViewModel: widget.detailViewModel,
      dashboardViewModel: widget.dashboardViewModel,
    );
  }

  Future<void> _pickAndAttachFiles() async {
    final result = await FilePicker.platform.pickFiles(
      allowMultiple: true,
      withData: true,
    );
    if (result == null || !mounted) return;
    final pending = <PendingAttachmentFile>[];
    for (final f in result.files) {
      final bytes = f.bytes;
      if (bytes == null) continue;
      pending.add(
        PendingAttachmentFile(
          fileName: f.name,
          mimeType: guessMimeTypeFromFileName(f.name),
          bytes: bytes,
        ),
      );
    }
    if (pending.isEmpty) return;
    setState(() => _attachingFile = true);
    try {
      await widget.detailViewModel.attachFilesToCurrentTask(pending);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Attached ${pending.length} file(s) to this task.'),
          ),
        );
      }
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Attach failed: $err')),
        );
      }
    } finally {
      if (mounted) setState(() => _attachingFile = false);
    }
  }

  Future<void> _previewArtifact(TaskArtifact artifact) async {
    if (artifact.id == null || artifact.id!.isEmpty) {
      if (artifact.url != null && artifact.url!.isNotEmpty) {
        await launchUrl(Uri.parse(artifact.url!));
      }
      return;
    }

    showDialog<void>(
      context: context,
      builder: (ctx) {
        return FutureBuilder<DeliverableContent>(
          future: widget.detailViewModel.loadDeliverablePreview(artifact.id!),
          builder: (context, snapshot) {
            final data = snapshot.data;
            return AlertDialog(
              title: Text(artifact.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              content: ConstrainedBox(
                constraints: const BoxConstraints(
                  minWidth: 320,
                  maxWidth: 680,
                  maxHeight: 520,
                ),
                child: snapshot.connectionState == ConnectionState.waiting
                    ? const Center(child: CircularProgressIndicator())
                    : snapshot.hasError
                        ? Text('Preview error: ${snapshot.error}')
                        : _buildArtifactPreviewBody(data!),
              ),
              actions: [
                if (data?.textContent != null)
                  TextButton.icon(
                    onPressed: () => _copyText(data!.textContent!, artifact.name),
                    icon: const Icon(Icons.copy_rounded, size: 16),
                    label: const Text('Copy'),
                  ),
                TextButton.icon(
                  onPressed: () => _downloadArtifact(artifact, anchorContext: ctx),
                  icon: const Icon(Icons.download_outlined, size: 16),
                  label: const Text('Download'),
                ),
                TextButton.icon(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    _reattachArtifact(artifact);
                  },
                  icon: const Icon(Icons.attach_file, size: 16),
                  label: const Text('Reattach'),
                ),
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(),
                  child: const Text('Close'),
                ),
              ],
            );
          },
        );
      },
    );
  }

  Widget _buildArtifactPreviewBody(DeliverableContent data) {
    if (data.mimeType.startsWith('image/') && data.contentBase64.isNotEmpty) {
      return SingleChildScrollView(
        child: Image.memory(base64Decode(data.contentBase64)),
      );
    }
    if (data.textContent != null) {
      final isMd = data.extension.toLowerCase() == 'md' ||
          data.extension.toLowerCase() == 'markdown' ||
          data.mimeType.contains('markdown');
      if (isMd) {
        return SingleChildScrollView(
          child: TaskMarkdownView(data: data.textContent!, fontSize: 13),
        );
      }
      return SingleChildScrollView(
        child: SelectionArea(
          child: Text(
            data.textContent!,
            style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
          ),
        ),
      );
    }
    return Text('Binary file (${data.mimeType}, ${data.size} bytes).');
  }

  Future<void> _control(String action) async {
    final detail = widget.detailViewModel.detail;
    final id = widget.detailViewModel.selectedWorkItemId;
    if (id == null) return;
    final normalized = action.trim().toLowerCase();
    const confirmable = {
      'stop',
      'kill',
      'cancel',
      'requeue_top',
      'pin_top',
      'start_top',
    };
    if (confirmable.contains(normalized) && detail != null) {
      final wsLabel = widget.dashboardViewModel.resolveWorkspaceName(
        detail.workItem.projectId,
        detail.workspaceName,
      );
      await TaskActionConfirmDialog.show(
        context,
        action: action,
        taskTitle: detail.workItem.title,
        workspaceName: wsLabel,
        taskStatus: detail.workItem.status,
        onExecute: () async {
          await widget.dashboardViewModel.controlTask(id, action);
          await widget.detailViewModel.refresh(silent: true);
        },
      );
      return;
    }
    await widget.dashboardViewModel.controlTask(id, action);
    await widget.detailViewModel.refresh(silent: true);
  }

  Widget _headerIconBtn({
    required IconData icon,
    required String tooltip,
    required VoidCallback? onPressed,
    Color? color,
  }) {
    return IconButton(
      onPressed: onPressed,
      icon: Icon(icon, size: 18, color: color),
      tooltip: tooltip,
      visualDensity: VisualDensity.compact,
      padding: const EdgeInsets.all(5),
      constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.detailViewModel,
      builder: (context, _) {
        final vm = widget.detailViewModel;
        final detail = vm.detail;

        if (vm.selectedWorkItemId == null) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text(
                'Select a task to inspect its status, 1-minute AI history, artifacts, and logs.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: Color(0xFF64748B)),
              ),
            ),
          );
        }

        if (vm.isLoading && detail == null) {
          return const Center(child: CircularProgressIndicator());
        }

        if (detail == null) {
          return Center(
            child: Text(vm.errorMessage ?? 'Task details unavailable.'),
          );
        }

        final task = detail.workItem;
        final attempts = detail.attempts;
        final activeAttempt = vm.activeAttempt;
        final wsLabel = widget.dashboardViewModel.resolveWorkspaceName(
          task.projectId,
          detail.workspaceName,
        );

        return DefaultTabController(
          length: 4,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Single-Row Compact Header Bar
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: Theme.of(context).cardColor,
                  border: const Border(bottom: BorderSide(color: Color(0xFFE2E8F0))),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            StatusBadge(status: task.status),
                            if (vm.isFollowingLive) ...[
                              const SizedBox(width: 6),
                              Semantics(
                                label: 'LIVE FOLLOWING',
                                child: const Tooltip(
                                  message: 'LIVE FOLLOWING',
                                  child: StatusBadge(status: 'online', label: 'LIVE'),
                                ),
                              ),
                            ],
                            if (vm.isPossiblyStuck) ...[
                              const SizedBox(width: 6),
                              const StatusBadge(
                                status: 'possibly_stuck',
                                label: 'POSSIBLY STUCK',
                              ),
                            ],
                            const SizedBox(width: 8),
                            ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 260),
                              child: Tooltip(
                                message: '${task.title} • $wsLabel',
                                child: Text(
                                  task.title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontSize: 14.5,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Flexible(
                      flex: 0,
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (task.isDraftOrStopped) ...[
                              _headerIconBtn(
                                icon: Icons.play_arrow_rounded,
                                tooltip: 'Start',
                                color: Theme.of(context).colorScheme.primary,
                                onPressed: () => _control('start'),
                              ),
                              _headerIconBtn(
                                icon: Icons.vertical_align_top_rounded,
                                tooltip: 'Start #1',
                                onPressed: () => _control('start_top'),
                              ),
                            ],
                            if (task.isRunning) ...[
                              _headerIconBtn(
                                icon: Icons.pause_circle_outline,
                                tooltip: 'Stop',
                                onPressed: () => _control('stop'),
                              ),
                              _headerIconBtn(
                                icon: Icons.stop_circle_outlined,
                                tooltip: 'Kill',
                                color: Colors.red,
                                onPressed: () => _control('kill'),
                              ),
                            ],
                            if (task.isQueued) ...[
                              _headerIconBtn(
                                icon: Icons.vertical_align_top_rounded,
                                tooltip: 'Pin #1',
                                onPressed: () => _control('requeue_top'),
                              ),
                              _headerIconBtn(
                                icon: Icons.pause_circle_outline,
                                tooltip: 'Pause',
                                onPressed: () => _control('stop'),
                              ),
                            ],
                            if (!task.isRunning &&
                                !task.isQueued &&
                                !task.isDraftOrStopped)
                              _headerIconBtn(
                                icon: Icons.replay_rounded,
                                tooltip: 'Re-queue #1',
                                onPressed: () => _control('requeue_top'),
                              ),
                            if (task.status != 'cancelled')
                              _headerIconBtn(
                                icon: Icons.cancel_outlined,
                                tooltip: 'Cancel',
                                color: Colors.red,
                                onPressed: () => _control('cancel'),
                              ),
                            if (attempts.length > 1)
                              PopupMenuButton<String>(
                                tooltip: 'Select attempt',
                                icon: const Icon(Icons.history_toggle_off, size: 18),
                                initialValue: activeAttempt?.id ?? attempts.first.id,
                                onSelected: vm.selectAttempt,
                                itemBuilder: (_) => attempts
                                    .map(
                                      (a) => PopupMenuItem<String>(
                                        value: a.id,
                                        child: Text(
                                          'Attempt #${a.attemptNo} (${a.status})',
                                          style: const TextStyle(fontSize: 12),
                                        ),
                                      ),
                                    )
                                    .toList(),
                              ),
                            _headerIconBtn(
                              icon: Icons.refresh,
                              tooltip: 'Refresh task',
                              onPressed: () => vm.refresh(),
                            ),
                            if (widget.canToggleFullDetail && !widget.isFullDetail)
                              _headerIconBtn(
                                icon: Icons.open_in_full,
                                tooltip: 'Full Width Detail',
                                onPressed: widget.onToggleFullDetail,
                              ),
                            if (widget.canToggleFullDetail && widget.isFullDetail) ...[
                              _headerIconBtn(
                                icon: Icons.vertical_split_outlined,
                                tooltip: 'Split View',
                                onPressed: widget.onToggleFullDetail,
                              ),
                              if (widget.onShowFullList != null)
                                _headerIconBtn(
                                  icon: Icons.view_list_outlined,
                                  tooltip: 'Full Width List',
                                  onPressed: widget.onShowFullList,
                                ),
                            ],
                            if (widget.showCloseButton)
                              _headerIconBtn(
                                icon: Icons.close,
                                tooltip: 'Close detail',
                                onPressed: widget.onClose,
                              ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),

              const TabBar(
                isScrollable: true,
                tabs: [
                  Tab(text: 'Overview & Comments'),
                  Tab(text: 'AI History (1m)'),
                  Tab(text: 'Artifacts'),
                  Tab(text: 'Logs & Diffs'),
                ],
              ),

              Expanded(
                child: TabBarView(
                  children: [
                    // 1. Overview & Comments
                    ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(14),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  crossAxisAlignment: CrossAxisAlignment.center,
                                  children: [
                                    const Text(
                                      'TASK & WORKSPACE',
                                      style: TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w700,
                                        color: Color(0xFF64748B),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Expanded(
                                      child: Align(
                                        alignment: Alignment.centerRight,
                                        child: Wrap(
                                          alignment: WrapAlignment.end,
                                          spacing: 4,
                                          runSpacing: 2,
                                          children: [
                                            TextButton.icon(
                                              onPressed: () =>
                                                  _copyText(task.id, 'Task Id'),
                                              style: TextButton.styleFrom(
                                                visualDensity:
                                                    VisualDensity.compact,
                                                tapTargetSize:
                                                    MaterialTapTargetSize
                                                        .shrinkWrap,
                                                padding:
                                                    const EdgeInsets.symmetric(
                                                  horizontal: 8,
                                                  vertical: 4,
                                                ),
                                                textStyle: const TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w600,
                                                ),
                                              ),
                                              icon: const Icon(
                                                Icons.copy_rounded,
                                                size: 13.5,
                                              ),
                                              label: const Text('Copy Task Id'),
                                            ),
                                            TextButton.icon(
                                              onPressed: () => _copyText(
                                                task.projectId,
                                                'Workspace Id',
                                              ),
                                              style: TextButton.styleFrom(
                                                visualDensity:
                                                    VisualDensity.compact,
                                                tapTargetSize:
                                                    MaterialTapTargetSize
                                                        .shrinkWrap,
                                                padding:
                                                    const EdgeInsets.symmetric(
                                                  horizontal: 8,
                                                  vertical: 4,
                                                ),
                                                textStyle: const TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w600,
                                                ),
                                              ),
                                              icon: const Icon(
                                                Icons.content_copy_outlined,
                                                size: 13.5,
                                              ),
                                              label: const Text(
                                                  'Copy Workspace Id'),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                SelectionArea(
                                  child: Text(
                                    task.title,
                                    style: const TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Row(
                                  children: [
                                    const Icon(
                                      Icons.workspaces_outlined,
                                      size: 15,
                                      color: Color(0xFF64748B),
                                    ),
                                    const SizedBox(width: 6),
                                    Expanded(
                                      child: SelectionArea(
                                        child: Text(
                                          wsLabel,
                                          style: const TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w600,
                                            color: Color(0xFF475569),
                                          ),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),
                        if (task.bodyMarkdown != null &&
                            task.bodyMarkdown!.trim().isNotEmpty) ...[
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      const Expanded(
                                        child: Text(
                                          'TASK PROMPT & CONTEXT',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: Color(0xFF64748B),
                                          ),
                                        ),
                                      ),
                                      TextButton.icon(
                                        onPressed: () => _copyText(
                                          task.bodyMarkdown!,
                                          'overview',
                                        ),
                                        icon: const Icon(Icons.copy_rounded, size: 14),
                                        label: const Text('Copy'),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 8),
                                  TaskMarkdownView(data: task.bodyMarkdown!),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],
                        if (task.outcome != null && task.outcome!.trim().isNotEmpty) ...[
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      const Expanded(
                                        child: Text(
                                          'OUTCOME',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: Color(0xFF059669),
                                          ),
                                        ),
                                      ),
                                      TextButton.icon(
                                        onPressed: () => _copyText(
                                          task.outcome!,
                                          'outcome',
                                        ),
                                        icon: const Icon(Icons.copy_rounded, size: 14),
                                        label: const Text('Copy'),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 8),
                                  TaskMarkdownView(data: task.outcome!),
                                ],
                              ),
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],
                        const Text(
                          'Comments & Activity Timeline',
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 8),
                        if (detail.events.isEmpty)
                          const Text(
                            'No comments or events recorded yet.',
                            style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                          )
                        else
                          ...detail.events.map((ev) => Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: Card(
                                  child: Padding(
                                    padding: const EdgeInsets.all(12),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Expanded(
                                              child: Text(
                                                ev.isAiHistory
                                                    ? 'AI Progress History (Live)'
                                                    : (ev.actorName ??
                                                          ev.eventType),
                                                overflow: TextOverflow.ellipsis,
                                                style: const TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w700,
                                                ),
                                              ),
                                            ),
                                            if (ev.createdDate != null) ...[
                                              const SizedBox(width: 8),
                                              Text(
                                                ev.createdDate!,
                                                style: const TextStyle(
                                                  fontSize: 10,
                                                  color: Color(0xFF64748B),
                                                ),
                                              ),
                                            ],
                                            IconButton(
                                              onPressed: () => _copyText(
                                                ev.message,
                                                'comment',
                                              ),
                                              icon: const Icon(
                                                Icons.copy_rounded,
                                                size: 15,
                                              ),
                                              tooltip: 'Copy comment',
                                              visualDensity: VisualDensity.compact,
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 6),
                                        TaskMarkdownView(
                                          data: ev.message,
                                          fontSize: 12.5,
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              )),
                      ],
                    ),

                    // 2. AI History (Every 1 minute)
                    ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        if (vm.isPossiblyStuck)
                          Container(
                            margin: const EdgeInsets.only(bottom: 12),
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: const Color(0xFFFEF3C7),
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(color: const Color(0xFFF59E0B)),
                            ),
                            child: const Text(
                              'Worker has not observed new output for an extended window. The task may be stuck — inspect recent steps or Stop/Re-queue.',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF92400E),
                              ),
                            ),
                          ),
                        if (vm.aiHistory.isEmpty)
                          const Card(
                            child: Padding(
                              padding: EdgeInsets.all(20),
                              child: Text(
                                'No 1-minute AI progress summaries recorded yet for this attempt.',
                                style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                              ),
                            ),
                          )
                        else
                          ...vm.aiHistory.reversed.map((e) => Padding(
                                padding: const EdgeInsets.only(bottom: 10),
                                child: Card(
                                  child: Padding(
                                    padding: const EdgeInsets.all(14),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Wrap(
                                          spacing: 8,
                                          runSpacing: 4,
                                          crossAxisAlignment:
                                              WrapCrossAlignment.center,
                                          children: [
                                            Text(
                                              'Minute #${e.index}',
                                              style: const TextStyle(
                                                fontWeight: FontWeight.w700,
                                                fontSize: 13,
                                              ),
                                            ),
                                            StatusBadge(status: e.activityState),
                                            Text(
                                              e.phase,
                                              style: const TextStyle(
                                                fontSize: 11,
                                                fontFamily: 'monospace',
                                                color: Color(0xFF475569),
                                              ),
                                            ),
                                            Text(
                                              '${e.elapsedSeconds}s',
                                              style: const TextStyle(
                                                fontSize: 11,
                                                color: Color(0xFF64748B),
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 8),
                                        TaskMarkdownView(
                                          data: e.summary,
                                          fontSize: 13,
                                        ),
                                        if (e.recentToolCalls.isNotEmpty ||
                                            e.filesTouched.isNotEmpty) ...[
                                          const SizedBox(height: 8),
                                          Wrap(
                                            spacing: 6,
                                            runSpacing: 6,
                                            children: [
                                              ...e.recentToolCalls.map(
                                                (t) => Chip(
                                                  label: Text(
                                                    'Tool: $t',
                                                    style: const TextStyle(fontSize: 10),
                                                  ),
                                                  visualDensity: VisualDensity.compact,
                                                ),
                                              ),
                                              ...e.filesTouched.map(
                                                (f) => Chip(
                                                  label: Text(
                                                    f,
                                                    style: const TextStyle(fontSize: 10),
                                                  ),
                                                  visualDensity: VisualDensity.compact,
                                                ),
                                              ),
                                            ],
                                          ),
                                        ],
                                      ],
                                    ),
                                  ),
                                ),
                              )),
                      ],
                    ),

                    // 3. Artifacts
                    ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              'Artifacts (${detail.deliverables.length})',
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            OutlinedButton.icon(
                              onPressed: _attachingFile ? null : _pickAndAttachFiles,
                              icon: _attachingFile
                                  ? const SizedBox(
                                      width: 14,
                                      height: 14,
                                      child: CircularProgressIndicator(strokeWidth: 2),
                                    )
                                  : const Icon(Icons.upload_file, size: 16),
                              label: Text(_attachingFile ? 'Attaching...' : 'Attach File'),
                            ),
                          ],
                        ),
                        const SizedBox(height: 10),
                        if (detail.deliverables.isEmpty)
                          const Card(
                            child: Padding(
                              padding: EdgeInsets.all(20),
                              child: Text(
                                'No artifacts or deliverables attached to this task yet.',
                                style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                              ),
                            ),
                          )
                        else
                          ...detail.deliverables.map((art) => Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: Card(
                                  child: Padding(
                                    padding: const EdgeInsets.all(12),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            const Icon(Icons.insert_drive_file_outlined),
                                            const SizedBox(width: 10),
                                            Expanded(
                                              child: Column(
                                                crossAxisAlignment:
                                                    CrossAxisAlignment.start,
                                                children: [
                                                  Text(
                                                    art.name,
                                                    maxLines: 1,
                                                    overflow: TextOverflow.ellipsis,
                                                    style: const TextStyle(
                                                      fontWeight: FontWeight.w600,
                                                      fontSize: 13,
                                                    ),
                                                  ),
                                                  Text(
                                                    '${art.mimeType ?? art.extension ?? 'file'}${art.size != null ? ' • ${(art.size! / 1024).ceil()} KB' : ''}',
                                                    style: const TextStyle(
                                                      fontSize: 11,
                                                      color: Color(0xFF64748B),
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 10),
                                        Wrap(
                                          spacing: 8,
                                          runSpacing: 8,
                                          children: [
                                            FilledButton.tonalIcon(
                                              onPressed: () => _previewArtifact(art),
                                              icon: const Icon(
                                                Icons.visibility_outlined,
                                                size: 16,
                                              ),
                                              label: const Text('Preview'),
                                            ),
                                            Builder(
                                              builder: (btnCtx) => OutlinedButton.icon(
                                                onPressed: () => _downloadArtifact(
                                                  art,
                                                  anchorContext: btnCtx,
                                                ),
                                                icon: const Icon(
                                                  Icons.download_outlined,
                                                  size: 16,
                                                ),
                                                label: const Text('Download'),
                                              ),
                                            ),
                                            OutlinedButton.icon(
                                              onPressed: () => _reattachArtifact(art),
                                              icon: const Icon(
                                                Icons.attach_file,
                                                size: 16,
                                              ),
                                              label: const Text('Reattach'),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              )),
                      ],
                    ),

                    // 4. Logs & Diffs
                    Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              for (final t in ['tail', 'log', 'jsonl', 'patch'])
                                ChoiceChip(
                                  label: Text(t.toUpperCase()),
                                  selected: _selectedLogType == t,
                                  onSelected: (_) => _fetchLog(t),
                                ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          Expanded(
                            child: Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: const Color(0xFF0F172A),
                                borderRadius: BorderRadius.circular(12),
                              ),
                              child: _loadingLog
                                  ? const Center(child: CircularProgressIndicator())
                                  : SingleChildScrollView(
                                      child: SelectableText(
                                        _loadedLogContent ??
                                            activeAttempt?.logTail ??
                                            'Tap a log source above to load.',
                                        style: const TextStyle(
                                          fontFamily: 'monospace',
                                          fontSize: 11.5,
                                          color: Color(0xFFE2E8F0),
                                        ),
                                      ),
                                    ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
