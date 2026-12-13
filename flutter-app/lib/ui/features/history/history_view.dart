import 'package:flutter/material.dart';
import '../../core/app_theme.dart';
import '../../view_models/queue_dashboard_view_model.dart';

class HistoryView extends StatelessWidget {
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
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        final history = viewModel.filteredHistory;
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      decoration: const InputDecoration(
                        isDense: true,
                        hintText: 'Filter history by title, status, or workspace...',
                        prefixIcon: Icon(Icons.search, size: 18),
                      ),
                      onChanged: viewModel.setSearchQuery,
                    ),
                  ),
                  if (canToggleFullList) ...[
                    const SizedBox(width: 6),
                    IconButton(
                      onPressed: onToggleFullList,
                      icon: Icon(
                        isFullList
                            ? Icons.vertical_split_outlined
                            : Icons.open_in_full,
                        size: 18,
                      ),
                      tooltip: isFullList ? 'Split View' : 'Full Width List',
                      visualDensity: VisualDensity.compact,
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 12),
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
              else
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
                        onTap: () => onSelectTask(item.id),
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
                              if (item.outcome != null && item.outcome!.isNotEmpty)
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
                          onPressed: () =>
                              viewModel.controlTask(item.id, 'requeue_top'),
                          icon: const Icon(Icons.replay, size: 16),
                          label: const Text('Re-queue'),
                        ),
                      ),
                    ),
                  );
                }),
            ],
          ),
        );
      },
    );
  }
}
