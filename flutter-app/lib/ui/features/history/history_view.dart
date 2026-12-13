import 'package:flutter/material.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../core/app_theme.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../task_detail/task_action_confirm_dialog.dart';

class HistoryView extends StatefulWidget {
  const HistoryView({
    super.key,
    required this.viewModel,
    required this.selectedTaskId,
    required this.onSelectTask,
    this.canToggleFullList = false,
    this.isFullList = false,
    this.onToggleFullList,
  });

  final QueueDashboardViewModel viewModel;
  final String? selectedTaskId;
  final void Function(String workItemId) onSelectTask;
  final bool canToggleFullList;
  final bool isFullList;
  final VoidCallback? onToggleFullList;

  @override
  State<HistoryView> createState() => _HistoryViewState();
}

class _HistoryViewState extends State<HistoryView> {
  late final TextEditingController _searchController;

  @override
  void initState() {
    super.initState();
    _searchController =
        TextEditingController(text: widget.viewModel.searchQuery);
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

  Future<void> _confirmRequeue(BuildContext context, TaskItem item) async {
    final wsName = widget.viewModel.resolveWorkspaceName(
      item.projectId,
      item.workspaceName,
    );
    await TaskActionConfirmDialog.show(
      context,
      action: 'requeue_top',
      taskTitle: item.title,
      workspaceName: wsName,
      taskStatus: item.status,
      onExecute: () => widget.viewModel.controlTask(item.id, 'requeue_top'),
    );
  }

  @override
  Widget build(BuildContext context) {
    final viewModel = widget.viewModel;
    final selectedTaskId = widget.selectedTaskId;
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        final history = viewModel.filteredHistory;
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(resetPagination: true),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _searchController,
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText:
                            'Filter history by title, status, or workspace...',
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
              const SizedBox(height: 12),
              if (history.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(
                    viewModel.totalHistoryCount > history.length
                        ? 'Showing ${history.length} of ${viewModel.totalHistoryCount} tasks'
                        : 'History (${history.length})',
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: Color(0xFF64748B),
                    ),
                  ),
                ),
              if (history.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Center(
                      child: Text(
                        'No past, stopped, or lost tasks found.',
                        style: TextStyle(fontSize: 13, color: Color(0xFF64748B)),
                      ),
                    ),
                  ),
                )
              else ...[
                ...history.map((item) {
                  return Padding(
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
                      child: ListTile(
                        onTap: () => widget.onSelectTask(item.id),
                        title: Text(
                          item.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w600,
                            fontSize: 14,
                          ),
                        ),
                        subtitle: Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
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
                                  if (item.deliverables.isNotEmpty)
                                    Text(
                                      '• ${item.deliverables.length} artifact(s)',
                                      style: const TextStyle(fontSize: 11),
                                    ),
                                ],
                              ),
                              if (item.outcome != null &&
                                  item.outcome!.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Text(
                                    item.outcome!,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 11,
                                      color: Color(0xFF475569),
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        trailing: FilledButton.tonalIcon(
                          onPressed: () => _confirmRequeue(context, item),
                          icon: const Icon(Icons.replay, size: 16),
                          label: const Text('Re-queue'),
                        ),
                      ),
                    ),
                  );
                }),
                if (viewModel.hasMoreHistory) ...[
                  const SizedBox(height: 8),
                  Center(
                    child: OutlinedButton.icon(
                      onPressed: viewModel.isLoadingMoreHistory
                          ? null
                          : viewModel.loadMoreHistory,
                      icon: viewModel.isLoadingMoreHistory
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.expand_more, size: 18),
                      label: Text(
                        viewModel.isLoadingMoreHistory
                            ? 'Loading more...'
                            : 'Load More (${history.length} of ${viewModel.totalHistoryCount})',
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
