import 'package:flutter/material.dart';
import '../../core/app_theme.dart';
import '../../view_models/worker_fleet_view_model.dart';

class WorkerFleetView extends StatelessWidget {
  const WorkerFleetView({super.key, required this.viewModel});

  final WorkerFleetViewModel viewModel;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        if (viewModel.isLoading && viewModel.workers.isEmpty) {
          return const Center(child: CircularProgressIndicator());
        }
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Worker Fleet',
                          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                        ),
                        Text(
                          'Connected Mac & Linux orchestrator nodes, capability labels, and Drain controls',
                          style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    onPressed: () => viewModel.refresh(),
                    icon: const Icon(Icons.refresh),
                    tooltip: 'Refresh Fleet',
                  ),
                ],
              ),
              if (viewModel.errorMessage != null) ...[
                const SizedBox(height: 8),
                Text(
                  viewModel.errorMessage!,
                  style: const TextStyle(color: Colors.red, fontSize: 12),
                ),
              ],
              const SizedBox(height: 12),
              if (viewModel.workers.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Center(
                      child: Text(
                        'No worker heartbeats recorded yet.\nStart `npm run orchestrator` on your Mac or Linux worker.',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 13, color: Color(0xFF64748B)),
                      ),
                    ),
                  ),
                )
              else
                ...viewModel.workers.map((w) {
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Card(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  w.platform == 'darwin'
                                      ? Icons.laptop_mac
                                      : Icons.dns_outlined,
                                  size: 20,
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    w.workerId,
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 14,
                                    ),
                                  ),
                                ),
                                StatusBadge(status: w.status),
                                const SizedBox(width: 8),
                                Switch(
                                  value: w.draining,
                                  onChanged: (next) =>
                                      viewModel.setWorkerDrain(w.workerId, next),
                                ),
                                Text(
                                  w.draining ? 'Draining' : 'Accepting',
                                  style: const TextStyle(fontSize: 11),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              'Host: ${w.hostname} • Platform: ${w.platform} • PID: ${w.pid} • Active: ${w.activeCount}/${w.maxConcurrency}',
                              style: const TextStyle(
                                fontSize: 12,
                                color: Color(0xFF475569),
                              ),
                            ),
                            if (w.defaultModelObserved != null) ...[
                              const SizedBox(height: 4),
                              Text(
                                'Default Model: ${w.defaultModelObserved}',
                                style: const TextStyle(
                                  fontSize: 11,
                                  color: Color(0xFF64748B),
                                ),
                              ),
                            ],
                            if (w.labels.isNotEmpty) ...[
                              const SizedBox(height: 10),
                              Wrap(
                                spacing: 6,
                                runSpacing: 6,
                                children: w.labels
                                    .map(
                                      (l) => Chip(
                                        label: Text(l, style: const TextStyle(fontSize: 11)),
                                        visualDensity: VisualDensity.compact,
                                        padding: EdgeInsets.zero,
                                      ),
                                    )
                                    .toList(),
                              ),
                            ],
                          ],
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
