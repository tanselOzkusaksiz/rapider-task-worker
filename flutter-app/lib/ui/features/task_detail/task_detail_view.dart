import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../core/app_theme.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../../view_models/task_detail_view_model.dart';

class TaskDetailView extends StatefulWidget {
  const TaskDetailView({
    super.key,
    required this.detailViewModel,
    required this.dashboardViewModel,
    this.showCloseButton = false,
    this.onClose,
  });

  final TaskDetailViewModel detailViewModel;
  final QueueDashboardViewModel dashboardViewModel;
  final bool showCloseButton;
  final VoidCallback? onClose;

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
                        : _buildArtifactPreviewBody(snapshot.data!),
              ),
              actions: [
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
    final id = widget.detailViewModel.selectedWorkItemId;
    if (id == null) return;
    await widget.dashboardViewModel.controlTask(id, action);
    await widget.detailViewModel.refresh(silent: true);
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

        return DefaultTabController(
          length: 4,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Header Bar
              Container(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                decoration: BoxDecoration(
                  color: Theme.of(context).cardColor,
                  border: const Border(bottom: BorderSide(color: Color(0xFFE2E8F0))),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        StatusBadge(status: task.status),
                        if (vm.isFollowingLive)
                          const StatusBadge(
                            status: 'online',
                            label: 'LIVE FOLLOWING',
                          ),
                        if (vm.isPossiblyStuck)
                          const StatusBadge(
                            status: 'possibly_stuck',
                            label: 'POSSIBLY STUCK',
                          ),
                        Text(
                          detail.workspaceName,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: Color(0xFF475569),
                          ),
                        ),
                        IconButton(
                          icon: const Icon(Icons.refresh, size: 18),
                          onPressed: () => vm.refresh(),
                          tooltip: 'Refresh task',
                        ),
                        if (widget.showCloseButton)
                          IconButton(
                            icon: const Icon(Icons.close, size: 18),
                            onPressed: widget.onClose,
                          ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      task.title,
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (task.isDraftOrStopped) ...[
                          FilledButton.icon(
                            onPressed: () => _control('start'),
                            icon: const Icon(Icons.play_arrow, size: 16),
                            label: const Text('Start'),
                          ),
                          OutlinedButton.icon(
                            onPressed: () => _control('start_top'),
                            icon: const Icon(Icons.vertical_align_top, size: 16),
                            label: const Text('Start #1'),
                          ),
                        ],
                        if (task.isRunning) ...[
                          FilledButton.tonalIcon(
                            onPressed: () => _control('stop'),
                            icon: const Icon(Icons.pause_circle_outline, size: 16),
                            label: const Text('Stop'),
                          ),
                          OutlinedButton.icon(
                            onPressed: () => _control('kill'),
                            icon: const Icon(Icons.stop_circle,
                                size: 16, color: Colors.red),
                            label: const Text('Kill',
                                style: TextStyle(color: Colors.red)),
                          ),
                        ],
                        if (task.isQueued) ...[
                          OutlinedButton.icon(
                            onPressed: () => _control('requeue_top'),
                            icon: const Icon(Icons.vertical_align_top, size: 16),
                            label: const Text('Pin #1'),
                          ),
                          OutlinedButton.icon(
                            onPressed: () => _control('stop'),
                            icon: const Icon(Icons.pause, size: 16),
                            label: const Text('Pause'),
                          ),
                        ],
                        if (!task.isRunning && !task.isQueued && !task.isDraftOrStopped)
                          FilledButton.tonalIcon(
                            onPressed: () => _control('requeue_top'),
                            icon: const Icon(Icons.replay, size: 16),
                            label: const Text('Re-queue #1'),
                          ),
                        if (task.status != 'cancelled')
                          TextButton.icon(
                            onPressed: () => _control('cancel'),
                            icon: const Icon(Icons.cancel_outlined,
                                size: 16, color: Colors.red),
                            label: const Text('Cancel',
                                style: TextStyle(color: Colors.red)),
                          ),
                        if (attempts.isNotEmpty)
                          DropdownButton<String>(
                            value: activeAttempt?.id ?? attempts.first.id,
                            items: attempts
                                .map(
                                  (a) => DropdownMenuItem(
                                    value: a.id,
                                    child: Text(
                                      'Attempt #${a.attemptNo} (${a.status})',
                                      style: const TextStyle(fontSize: 12),
                                    ),
                                  ),
                                )
                                .toList(),
                            onChanged: vm.selectAttempt,
                          ),
                      ],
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
                        if (task.bodyMarkdown != null &&
                            task.bodyMarkdown!.trim().isNotEmpty) ...[
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Text(
                                    'TASK PROMPT & CONTEXT',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w700,
                                      color: Color(0xFF64748B),
                                    ),
                                  ),
                                  const SizedBox(height: 8),
                                  SelectableText(task.bodyMarkdown!),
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
                                  const Text(
                                    'OUTCOME',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w700,
                                      color: Color(0xFF059669),
                                    ),
                                  ),
                                  const SizedBox(height: 8),
                                  SelectableText(task.outcome!),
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
                                          ],
                                        ),
                                        const SizedBox(height: 6),
                                        SelectionArea(
                                          child: Text(
                                            ev.message,
                                            style: const TextStyle(fontSize: 12),
                                          ),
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
                                        SelectionArea(
                                          child: Text(
                                            e.summary,
                                            style: const TextStyle(fontSize: 13),
                                          ),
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
                                  child: ListTile(
                                    leading: const Icon(Icons.insert_drive_file_outlined),
                                    title: Text(
                                      art.name,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w600,
                                        fontSize: 13,
                                      ),
                                    ),
                                    subtitle: Text(
                                      '${art.mimeType ?? art.extension ?? 'file'}${art.size != null ? ' • ${(art.size! / 1024).ceil()} KB' : ''}',
                                      style: const TextStyle(fontSize: 11),
                                    ),
                                    trailing: FilledButton.tonalIcon(
                                      onPressed: () => _previewArtifact(art),
                                      icon: const Icon(Icons.visibility_outlined, size: 16),
                                      label: const Text('Preview'),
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
