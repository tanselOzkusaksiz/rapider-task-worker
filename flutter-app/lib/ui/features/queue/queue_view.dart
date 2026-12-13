import 'package:flutter/material.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../core/app_theme.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../task_detail/task_action_confirm_dialog.dart';

class QueueView extends StatefulWidget {
  const QueueView({
    super.key,
    required this.viewModel,
    required this.selectedTaskId,
    required this.onSelectTask,
    required this.onCreateTask,
    this.canToggleFullList = false,
    this.isFullList = false,
    this.onToggleFullList,
  });

  final QueueDashboardViewModel viewModel;
  final String? selectedTaskId;
  final void Function(String workItemId) onSelectTask;
  final VoidCallback onCreateTask;
  final bool canToggleFullList;
  final bool isFullList;
  final VoidCallback? onToggleFullList;

  @override
  State<QueueView> createState() => _QueueViewState();
}

class _QueueViewState extends State<QueueView> {
  late final TextEditingController _searchController;

  @override
  void initState() {
    super.initState();
    _searchController = TextEditingController(text: widget.viewModel.searchQuery);
    widget.viewModel.addListener(_syncSearchText);
  }

  @override
  void dispose() {
    widget.viewModel.removeListener(_syncSearchText);
    _searchController.dispose();
    super.dispose();
  }

  void _syncSearchText() {
    if (_searchController.text != widget.viewModel.searchQuery) {
      _searchController.value = TextEditingValue(
        text: widget.viewModel.searchQuery,
        selection: TextSelection.collapsed(
          offset: widget.viewModel.searchQuery.length,
        ),
      );
    }
  }

  Future<void> _confirmAndControl(
    BuildContext context,
    TaskItem item,
    String action,
  ) async {
    final wsName = widget.viewModel.resolveWorkspaceName(
      item.projectId,
      item.workspaceName,
    );
    await TaskActionConfirmDialog.show(
      context,
      action: action,
      taskTitle: item.title,
      workspaceName: wsName,
      taskStatus: item.status,
      onExecute: () => widget.viewModel.controlTask(item.id, action),
    );
  }

  @override
  Widget build(BuildContext context) {
    final viewModel = widget.viewModel;
    final selectedTaskId = widget.selectedTaskId;
    final onSelectTask = widget.onSelectTask;
    final onCreateTask = widget.onCreateTask;
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        final ov = viewModel.overview;
        if (viewModel.isLoading && ov == null) {
          return const Center(child: CircularProgressIndicator());
        }

        final activeTasks = ov?.activeTasks ?? const <TaskItem>[];
        final queued = viewModel.filteredQueue;
        final drafts = viewModel.filteredDrafts;

        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              // Search + Full-Width List Toggle
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _searchController,
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText: 'Search tasks or workspace...',
                        prefixIcon: Icon(Icons.search, size: 18),
                      ),
                      onChanged: viewModel.setSearchQuery,
                    ),
                  ),
                  if (widget.canToggleFullList) ...[
                    const SizedBox(width: 6),
                    IconButton(
                      onPressed: widget.onToggleFullList,
                      icon: Icon(
                        widget.isFullList
                            ? Icons.vertical_split_outlined
                            : Icons.open_in_full,
                        size: 18,
                      ),
                      tooltip:
                          widget.isFullList ? 'Split View' : 'Full Width List',
                      visualDensity: VisualDensity.compact,
                    ),
                  ],
                ],
              ),

              if (viewModel.hasActiveFilters) ...[
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    const Text(
                      'ACTIVE:',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: Color(0xFF64748B),
                      ),
                    ),
                    if (viewModel.searchQuery.trim().isNotEmpty)
                      InputChip(
                        label: Text('Search: "${viewModel.searchQuery.trim()}"'),
                        onDeleted: () => viewModel.setSearchQuery(''),
                      ),
                    TextButton(
                      onPressed: viewModel.clearAllFilters,
                      child: const Text('Clear all'),
                    ),
                  ],
                ),
              ],

              const SizedBox(height: 16),

              // Active Running Tasks
              Row(
                children: [
                  const Icon(Icons.bolt, color: Color(0xFF10B981), size: 18),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      'Currently Running (${activeTasks.length})',
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              if (activeTasks.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Text(
                      'No tasks are currently running. Workers claim queued tasks automatically.',
                      style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                    ),
                  ),
                )
              else
                ...activeTasks.map((t) => _RunningTaskCard(
                      task: t,
                      workspaceLabel: viewModel.resolveWorkspaceName(
                        t.projectId,
                        t.workspaceName,
                      ),
                      selected: t.id == selectedTaskId,
                      onTap: () => onSelectTask(t.id),
                      onStop: () => _confirmAndControl(context, t, 'stop'),
                      onKill: () => _confirmAndControl(context, t, 'kill'),
                    )),

              const SizedBox(height: 20),

              // Queued Tasks
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      viewModel.totalQueuedCount > queued.length
                          ? 'Queued Tasks (${queued.length} of ${viewModel.totalQueuedCount})'
                          : 'Queued Tasks (${queued.length})',
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                    ),
                  ),
                  TextButton.icon(
                    onPressed: onCreateTask,
                    icon: const Icon(Icons.add, size: 18),
                    label: const Text('New Task'),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              if (queued.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Text(
                      'Queue is empty.',
                      style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                    ),
                  ),
                )
              else
                ReorderableListView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  buildDefaultDragHandles: false,
                  itemCount: queued.length,
                  onReorderItem: viewModel.reorderQueueItem,
                  itemBuilder: (context, index) {
                    final item = queued[index];
                    return Padding(
                      key: ValueKey(item.id),
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Card(
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                          side: BorderSide(
                            color: item.id == selectedTaskId
                                ? Theme.of(context).colorScheme.primary
                                : const Color(0xFFE2E8F0),
                            width: item.id == selectedTaskId ? 1.8 : 1,
                          ),
                        ),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: () => onSelectTask(item.id),
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                ReorderableDragStartListener(
                                  index: index,
                                  child: Padding(
                                    padding: const EdgeInsets.only(right: 10, top: 2),
                                    child: Column(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        const Icon(Icons.drag_handle, size: 18),
                                        Text(
                                          '#${item.rank ?? index + 1}',
                                          style: const TextStyle(
                                            fontSize: 10,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        item.title,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w600,
                                          fontSize: 14,
                                        ),
                                      ),
                                      const SizedBox(height: 6),
                                      Wrap(
                                        spacing: 6,
                                        runSpacing: 4,
                                        crossAxisAlignment: WrapCrossAlignment.center,
                                        children: [
                                          StatusBadge(status: item.status),
                                          Text(
                                            viewModel.resolveWorkspaceName(
                                              item.projectId,
                                              item.workspaceName,
                                            ),
                                            style: const TextStyle(fontSize: 11),
                                          ),
                                          if (item.preferredModel != null)
                                            Text(
                                              '• ${item.preferredModel}',
                                              style: const TextStyle(
                                                fontSize: 11,
                                                color: Color(0xFF4F46E5),
                                              ),
                                            ),
                                        ],
                                      ),
                                      const SizedBox(height: 8),
                                      Wrap(
                                        spacing: 6,
                                        runSpacing: 4,
                                        children: [
                                          OutlinedButton.icon(
                                            onPressed: () => _confirmAndControl(
                                                context, item, 'requeue_top'),
                                            icon: const Icon(
                                                Icons.vertical_align_top,
                                                size: 15),
                                            label: const Text('Pin #1'),
                                          ),
                                          OutlinedButton.icon(
                                            onPressed: () => _confirmAndControl(
                                                context, item, 'stop'),
                                            icon: const Icon(
                                                Icons.pause_circle_outline,
                                                size: 15),
                                            label: const Text('Pause'),
                                          ),
                                          TextButton.icon(
                                            onPressed: () => _confirmAndControl(
                                                context, item, 'cancel'),
                                            icon: const Icon(Icons.cancel_outlined,
                                                size: 15, color: Colors.red),
                                            label: const Text('Cancel',
                                                style: TextStyle(color: Colors.red)),
                                          ),
                                        ],
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                ),
              if (viewModel.hasMoreQueue) ...[
                const SizedBox(height: 8),
                Center(
                  child: OutlinedButton.icon(
                    onPressed: viewModel.isLoadingMoreQueue
                        ? null
                        : viewModel.loadMoreQueue,
                    icon: viewModel.isLoadingMoreQueue
                        ? const SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.expand_more, size: 18),
                    label: Text(
                      viewModel.isLoadingMoreQueue
                          ? 'Loading more...'
                          : 'Load More (${queued.length} of ${viewModel.totalQueuedCount})',
                    ),
                  ),
                ),
              ],

              if (drafts.isNotEmpty) ...[
                const SizedBox(height: 20),
                Text(
                  viewModel.totalDraftCount > drafts.length
                      ? 'Draft & Stopped Tasks (${drafts.length} of ${viewModel.totalDraftCount})'
                      : 'Draft & Stopped Tasks (${drafts.length})',
                  style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 8),
                ...drafts.map((item) => Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Card(
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                          side: BorderSide(
                            color: item.id == selectedTaskId
                                ? Theme.of(context).colorScheme.primary
                                : const Color(0xFFE2E8F0),
                            width: item.id == selectedTaskId ? 1.8 : 1,
                          ),
                        ),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: () => onSelectTask(item.id),
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  item.title,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w600,
                                    fontSize: 14,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Wrap(
                                  spacing: 6,
                                  runSpacing: 4,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    StatusBadge(status: item.status),
                                    Text(
                                      viewModel.resolveWorkspaceName(
                                        item.projectId,
                                        item.workspaceName,
                                      ),
                                      style: const TextStyle(fontSize: 11),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 8),
                                Wrap(
                                  spacing: 8,
                                  runSpacing: 4,
                                  children: [
                                    FilledButton.tonalIcon(
                                      onPressed: () =>
                                          viewModel.controlTask(item.id, 'start'),
                                      icon: const Icon(Icons.play_arrow, size: 16),
                                      label: const Text('Start'),
                                    ),
                                    TextButton.icon(
                                      onPressed: () => _confirmAndControl(
                                          context, item, 'cancel'),
                                      icon: const Icon(Icons.cancel_outlined,
                                          size: 16, color: Colors.red),
                                      label: const Text('Cancel',
                                          style: TextStyle(color: Colors.red)),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    )),
                if (viewModel.hasMoreDrafts) ...[
                  const SizedBox(height: 8),
                  Center(
                    child: OutlinedButton.icon(
                      onPressed: viewModel.isLoadingMoreDrafts
                          ? null
                          : viewModel.loadMoreDrafts,
                      icon: viewModel.isLoadingMoreDrafts
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.expand_more, size: 18),
                      label: Text(
                        viewModel.isLoadingMoreDrafts
                            ? 'Loading more...'
                            : 'Load More Drafts (${drafts.length} of ${viewModel.totalDraftCount})',
                      ),
                    ),
                  ),
                ],
              ],
            ],
          ),
        );
      },
    );
  }
}

class _RunningTaskCard extends StatelessWidget {
  const _RunningTaskCard({
    required this.task,
    required this.workspaceLabel,
    required this.selected,
    required this.onTap,
    required this.onStop,
    required this.onKill,
  });

  final TaskItem task;
  final String workspaceLabel;
  final bool selected;
  final VoidCallback onTap;
  final VoidCallback onStop;
  final VoidCallback onKill;

  @override
  Widget build(BuildContext context) {
    final latestAi = task.latestAiHistoryEntry;
    final isStuck =
        task.execution?.isStuckSuspected == true || (latestAi?.isPossiblyStuck ?? false);

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Card(
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(
            color: selected
                ? Theme.of(context).colorScheme.primary
                : isStuck
                    ? const Color(0xFFF59E0B)
                    : const Color(0xFF93C5FD),
            width: selected ? 1.8 : 1.2,
          ),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    StatusBadge(status: task.execution?.status ?? task.status),
                    if (task.execution != null)
                      Text(
                        'Attempt #${task.execution!.attemptNo}',
                        style: const TextStyle(fontSize: 11, color: Color(0xFF64748B)),
                      ),
                    if (isStuck)
                      const StatusBadge(
                        status: 'possibly_stuck',
                        label: 'POSSIBLY STUCK',
                      ),
                    TextButton.icon(
                      onPressed: onStop,
                      icon: const Icon(Icons.pause_circle_outline, size: 16),
                      label: const Text('Stop'),
                    ),
                    IconButton(
                      onPressed: onKill,
                      icon: const Icon(Icons.stop_circle, color: Colors.red, size: 18),
                      tooltip: 'Kill',
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  task.title,
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 2),
                Text(
                  '$workspaceLabel • ${task.execution?.resolvedModel ?? task.preferredModel ?? 'default'} • ${task.execution?.workerId ?? ''}',
                  style: const TextStyle(fontSize: 11, color: Color(0xFF64748B)),
                ),
                if (latestAi != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: isStuck
                          ? const Color(0xFFFEF3C7)
                          : const Color(0xFFECFDF5),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      '1m AI Update (#${latestAi.index}): ${latestAi.summary}',
                      style: TextStyle(
                        fontSize: 12,
                        color: isStuck
                            ? const Color(0xFF92400E)
                            : const Color(0xFF065F46),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
