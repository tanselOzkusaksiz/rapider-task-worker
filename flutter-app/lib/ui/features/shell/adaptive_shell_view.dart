import 'package:flutter/material.dart';
import '../../core/app_theme.dart';
import '../../view_models/app_session_view_model.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../../view_models/task_detail_view_model.dart';
import '../../view_models/worker_fleet_view_model.dart';
import '../alerts/alerts_settings_view.dart';
import '../history/history_view.dart';
import '../queue/new_task_dialog.dart';
import '../queue/queue_view.dart';
import '../task_detail/task_detail_view.dart';
import '../workers/worker_fleet_view.dart';

enum SplitPaneLayoutMode { split, fullList, fullDetail }

class AdaptiveShellView extends StatefulWidget {
  const AdaptiveShellView({
    super.key,
    required this.sessionViewModel,
    required this.dashboardViewModel,
    required this.detailViewModel,
    required this.workerFleetViewModel,
  });

  final AppSessionViewModel sessionViewModel;
  final QueueDashboardViewModel dashboardViewModel;
  final TaskDetailViewModel detailViewModel;
  final WorkerFleetViewModel workerFleetViewModel;

  @override
  State<AdaptiveShellView> createState() => _AdaptiveShellViewState();
}

class _AdaptiveShellViewState extends State<AdaptiveShellView> {
  int _navIndex = 0;
  SplitPaneLayoutMode _paneMode = SplitPaneLayoutMode.split;

  void _openTask(String workItemId, double maxWidth) {
    widget.detailViewModel.selectTask(workItemId);
    if (maxWidth >= 820) {
      setState(() {
        if (_navIndex == 3) _navIndex = 0;
        if (_paneMode == SplitPaneLayoutMode.fullList) {
          _paneMode = SplitPaneLayoutMode.split;
        }
      });
    }
    if (maxWidth < 650) {
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Task Details')),
            body: TaskDetailView(
              detailViewModel: widget.detailViewModel,
              dashboardViewModel: widget.dashboardViewModel,
            ),
          ),
        ),
      );
    } else if (maxWidth < 820) {
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => SizedBox(
          height: MediaQuery.sizeOf(context).height * 0.88,
          child: TaskDetailView(
            detailViewModel: widget.detailViewModel,
            dashboardViewModel: widget.dashboardViewModel,
            showCloseButton: true,
            onClose: () => Navigator.of(context).pop(),
          ),
        ),
      );
    }
  }

  Future<void> _openNewTaskDialog() async {
    await NewTaskDialog.show(context, widget.dashboardViewModel);
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final maxWidth = constraints.maxWidth;
        final isCompact = maxWidth < 650;
        final isSplitDetail = maxWidth >= 820;
        final isWideDesktop = maxWidth >= 1100;

        return ListenableBuilder(
          listenable: Listenable.merge([
            widget.dashboardViewModel,
            widget.detailViewModel,
          ]),
          builder: (context, _) {
            final ov = widget.dashboardViewModel.overview;
            final globalStatus = ov == null
                ? 'CONNECTING'
                : ov.hardPaused
                    ? 'HARD STOPPED'
                    : ov.paused
                        ? 'PAUSED'
                        : 'RUNNING';

            final bodyContent = IndexedStack(
              index: _navIndex,
              children: [
                QueueView(
                  viewModel: widget.dashboardViewModel,
                  selectedTaskId: widget.detailViewModel.selectedWorkItemId,
                  onSelectTask: (id) => _openTask(id, maxWidth),
                  onCreateTask: _openNewTaskDialog,
                  canToggleFullList: isSplitDetail,
                  isFullList: _paneMode == SplitPaneLayoutMode.fullList,
                  onToggleFullList: () {
                    setState(() {
                      _paneMode = _paneMode == SplitPaneLayoutMode.fullList
                          ? SplitPaneLayoutMode.split
                          : SplitPaneLayoutMode.fullList;
                    });
                  },
                ),
                HistoryView(
                  viewModel: widget.dashboardViewModel,
                  selectedTaskId: widget.detailViewModel.selectedWorkItemId,
                  onSelectTask: (id) => _openTask(id, maxWidth),
                  canToggleFullList: isSplitDetail,
                  isFullList: _paneMode == SplitPaneLayoutMode.fullList,
                  onToggleFullList: () {
                    setState(() {
                      _paneMode = _paneMode == SplitPaneLayoutMode.fullList
                          ? SplitPaneLayoutMode.split
                          : SplitPaneLayoutMode.fullList;
                    });
                  },
                ),
                WorkerFleetView(viewModel: widget.workerFleetViewModel),
                AlertsSettingsView(
                  sessionViewModel: widget.sessionViewModel,
                  onOpenTask: (id) => _openTask(id, maxWidth),
                ),
              ],
            );

            return Scaffold(
              appBar: AppBar(
                title: Row(
                  children: [
                    const Flexible(
                      child: Text(
                        'Rapider Task Manager',
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                    ),
                    const SizedBox(width: 8),
                    StatusBadge(
                      status: ov?.hardPaused == true
                          ? 'failed'
                          : ov?.paused == true
                              ? 'pending'
                              : 'online',
                      label: globalStatus,
                    ),
                    if (!isCompact && ov != null) ...[
                      const SizedBox(width: 12),
                      Flexible(
                        child: Text(
                          'Slots ${ov.activeCount}/${ov.maxConcurrent} • Queued ${ov.totalQueuedCount}',
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xFF64748B),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
                actions: [
                  if (ov != null)
                    IconButton(
                      icon: Icon(
                        ov.paused || ov.hardPaused
                            ? Icons.play_arrow
                            : Icons.pause,
                      ),
                      tooltip: ov.paused || ov.hardPaused
                          ? 'Resume Orchestrator'
                          : 'Pause Orchestrator',
                      onPressed: () => widget.dashboardViewModel.updateGlobalConfig(
                        paused: !(ov.paused || ov.hardPaused),
                        hardPaused: false,
                      ),
                    ),
                  if (!isCompact)
                    Padding(
                      padding: const EdgeInsets.only(right: 12),
                      child: FilledButton.icon(
                        onPressed: _openNewTaskDialog,
                        icon: const Icon(Icons.add, size: 18),
                        label: const Text('New Task'),
                      ),
                    ),
                ],
              ),
              floatingActionButton: isCompact
                  ? FloatingActionButton.extended(
                      onPressed: _openNewTaskDialog,
                      icon: const Icon(Icons.add),
                      label: const Text('New Task'),
                    )
                  : null,
              bottomNavigationBar: isCompact
                  ? NavigationBar(
                      selectedIndex: _navIndex,
                      onDestinationSelected: (idx) {
                        setState(() => _navIndex = idx);
                        if (idx == 2) widget.workerFleetViewModel.refresh();
                      },
                      destinations: const [
                        NavigationDestination(
                          icon: Icon(Icons.queue_outlined),
                          selectedIcon: Icon(Icons.queue),
                          label: 'Queue',
                        ),
                        NavigationDestination(
                          icon: Icon(Icons.history),
                          label: 'History',
                        ),
                        NavigationDestination(
                          icon: Icon(Icons.dns_outlined),
                          label: 'Workers',
                        ),
                        NavigationDestination(
                          icon: Icon(Icons.notifications_outlined),
                          label: 'Alerts',
                        ),
                      ],
                    )
                  : null,
              body: isCompact
                  ? bodyContent
                  : Row(
                      children: [
                        NavigationRail(
                          selectedIndex: _navIndex,
                          extended: maxWidth >= 1320,
                          onDestinationSelected: (idx) {
                            setState(() => _navIndex = idx);
                            if (idx == 2) widget.workerFleetViewModel.refresh();
                          },
                          destinations: const [
                            NavigationRailDestination(
                              icon: Icon(Icons.queue_outlined),
                              selectedIcon: Icon(Icons.queue),
                              label: Text('Queue'),
                            ),
                            NavigationRailDestination(
                              icon: Icon(Icons.history),
                              label: Text('History'),
                            ),
                            NavigationRailDestination(
                              icon: Icon(Icons.dns_outlined),
                              label: Text('Workers'),
                            ),
                            NavigationRailDestination(
                              icon: Icon(Icons.notifications_outlined),
                              label: Text('Alerts'),
                            ),
                          ],
                        ),
                        const VerticalDivider(width: 1),
                        if (_paneMode != SplitPaneLayoutMode.fullDetail)
                          Expanded(flex: 5, child: bodyContent),
                        if (isSplitDetail &&
                            _paneMode != SplitPaneLayoutMode.fullList &&
                            (_paneMode == SplitPaneLayoutMode.fullDetail ||
                                isWideDesktop ||
                                widget.detailViewModel.selectedWorkItemId != null)) ...[
                          if (_paneMode != SplitPaneLayoutMode.fullDetail)
                            const VerticalDivider(width: 1),
                          Expanded(
                            flex: 5,
                            child: TaskDetailView(
                              detailViewModel: widget.detailViewModel,
                              dashboardViewModel: widget.dashboardViewModel,
                              showCloseButton: !isWideDesktop,
                              onClose: () {
                                if (_paneMode == SplitPaneLayoutMode.fullDetail) {
                                  setState(() => _paneMode = SplitPaneLayoutMode.split);
                                }
                                widget.detailViewModel.clearSelection();
                              },
                              canToggleFullDetail: isSplitDetail,
                              isFullDetail: _paneMode == SplitPaneLayoutMode.fullDetail,
                              onToggleFullDetail: () {
                                setState(() {
                                  _paneMode = _paneMode == SplitPaneLayoutMode.fullDetail
                                      ? SplitPaneLayoutMode.split
                                      : SplitPaneLayoutMode.fullDetail;
                                });
                              },
                              onShowFullList: () {
                                setState(() => _paneMode = SplitPaneLayoutMode.fullList);
                              },
                            ),
                          ),
                        ],
                      ],
                    ),
            );
          },
        );
      },
    );
  }
}
