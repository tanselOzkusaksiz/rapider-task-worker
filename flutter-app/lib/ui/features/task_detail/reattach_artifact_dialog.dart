import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../core/app_theme.dart';
import '../../view_models/queue_dashboard_view_model.dart';
import '../../view_models/task_detail_view_model.dart';
import '../queue/new_task_dialog.dart';

class ReattachArtifactDialog extends StatefulWidget {
  const ReattachArtifactDialog({
    super.key,
    required this.artifact,
    required this.sourceWorkItemId,
    required this.sourceProjectId,
    required this.detailViewModel,
    required this.dashboardViewModel,
  });

  final TaskArtifact artifact;
  final String sourceWorkItemId;
  final String sourceProjectId;
  final TaskDetailViewModel detailViewModel;
  final QueueDashboardViewModel dashboardViewModel;

  static Future<void> show(
    BuildContext context, {
    required TaskArtifact artifact,
    required String sourceWorkItemId,
    required String sourceProjectId,
    required TaskDetailViewModel detailViewModel,
    required QueueDashboardViewModel dashboardViewModel,
  }) async {
    final result = await showDialog<_ReattachOutcome?>(
      context: context,
      builder: (_) => ReattachArtifactDialog(
        artifact: artifact,
        sourceWorkItemId: sourceWorkItemId,
        sourceProjectId: sourceProjectId,
        detailViewModel: detailViewModel,
        dashboardViewModel: dashboardViewModel,
      ),
    );
    if (result == null || !context.mounted) return;
    if (result.createNewTaskWithFile != null) {
      final created = await NewTaskDialog.show(
        context,
        dashboardViewModel,
        initialProjectId: sourceProjectId,
        initialAttachments: [result.createNewTaskWithFile!],
      );
      if (created != null && context.mounted) {
        detailViewModel.selectTask(created.id);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Created "${created.title}" with ${artifact.name}'),
          ),
        );
      }
      return;
    }
    if (result.attachedTargetTask != null) {
      final target = result.attachedTargetTask!;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Attached ${artifact.name} to "${target.title}"'),
          action: SnackBarAction(
            label: 'Open Task',
            onPressed: () => detailViewModel.selectTask(target.id),
          ),
        ),
      );
    }
  }

  @override
  State<ReattachArtifactDialog> createState() => _ReattachArtifactDialogState();
}

class _ReattachOutcome {
  const _ReattachOutcome({
    this.attachedTargetTask,
    this.createNewTaskWithFile,
  });

  final TaskItem? attachedTargetTask;
  final PendingAttachmentFile? createNewTaskWithFile;
}

class _ReattachArtifactDialogState extends State<ReattachArtifactDialog> {
  String _search = '';
  String? _selectedTargetId;
  bool _submitting = false;
  String? _error;

  Future<PendingAttachmentFile> _materializeArtifactBytes() async {
    final id = widget.artifact.id;
    if (id == null || id.isEmpty) {
      throw Exception('Artifact ID is missing and cannot be reattached.');
    }
    final content = await widget.detailViewModel.loadDeliverablePreview(id);
    final Uint8List bytes;
    if (content.contentBase64.isNotEmpty) {
      bytes = base64Decode(content.contentBase64);
    } else if (content.textContent != null) {
      bytes = Uint8List.fromList(utf8.encode(content.textContent!));
    } else {
      throw Exception('Artifact content is empty.');
    }
    final fileName =
        content.fileName.isNotEmpty ? content.fileName : widget.artifact.name;
    final mime = content.mimeType.isNotEmpty
        ? content.mimeType
        : guessMimeTypeFromFileName(fileName);
    return PendingAttachmentFile(
      fileName: fileName,
      mimeType: mime,
      bytes: bytes,
    );
  }

  Future<void> _attachToExisting(List<TaskItem> candidates) async {
    final target = candidates.where((t) => t.id == _selectedTargetId).firstOrNull;
    if (target == null) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final file = await _materializeArtifactBytes();
      await widget.dashboardViewModel.attachFilesToTask(
        workItemId: target.id,
        files: [file],
        projectId: target.projectId,
      );
      if (mounted) {
        Navigator.of(context).pop(_ReattachOutcome(attachedTargetTask: target));
      }
    } catch (err) {
      if (mounted) setState(() => _error = err.toString());
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _startNewTaskWithArtifact() async {
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final file = await _materializeArtifactBytes();
      if (mounted) {
        Navigator.of(context).pop(
          _ReattachOutcome(createNewTaskWithFile: file),
        );
      }
    } catch (err) {
      if (mounted) setState(() => _error = err.toString());
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final candidates = widget.dashboardViewModel.allKnownTasks
        .where((t) => t.id != widget.sourceWorkItemId)
        .where((t) {
      final q = _search.trim().toLowerCase();
      if (q.isEmpty) return true;
      return t.title.toLowerCase().contains(q) ||
          (t.workspaceName ?? '').toLowerCase().contains(q) ||
          t.status.toLowerCase().contains(q);
    }).toList();

    final screenSize = MediaQuery.sizeOf(context);
    final dialogWidth =
        math.min(520.0, math.max(280.0, screenSize.width - 32.0));
    final listHeight =
        math.min(280.0, math.max(140.0, screenSize.height * 0.36));

    return Semantics(
      explicitChildNodes: true,
      child: Dialog(
        insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
        child: SizedBox(
          width: dialogWidth,
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Semantics(
                  header: true,
                  child: const Text(
                    'Reattach Artifact to Task',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: const Color(0xFFF8FAFC),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: const Color(0xFFE2E8F0)),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.attach_file, size: 18),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        widget.artifact.name,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontWeight: FontWeight.w600,
                          fontSize: 13,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(
                  _error!,
                  style: const TextStyle(color: Color(0xFFB91C1C), fontSize: 12),
                ),
              ],
              const SizedBox(height: 10),
              TextField(
                decoration: const InputDecoration(
                  isDense: true,
                  hintText: 'Search target task by title or workspace...',
                  prefixIcon: Icon(Icons.search, size: 18),
                ),
                onChanged: (v) => setState(() => _search = v),
              ),
              const SizedBox(height: 10),
              SizedBox(
                height: listHeight,
                child: candidates.isEmpty
                    ? const Center(
                        child: Text(
                          'No matching tasks found. Use "New Task with Artifact..." below.',
                          textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                        ),
                      )
                    : ListView.builder(
                        itemCount: candidates.length,
                        itemBuilder: (context, idx) {
                          final item = candidates[idx];
                          final selected = item.id == _selectedTargetId;
                          return Card(
                            margin: const EdgeInsets.only(bottom: 6),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(10),
                              side: BorderSide(
                                color: selected
                                    ? Theme.of(context).colorScheme.primary
                                    : const Color(0xFFE2E8F0),
                                width: selected ? 1.8 : 1,
                              ),
                            ),
                            child: ListTile(
                              dense: true,
                              onTap: _submitting
                                  ? null
                                  : () => setState(() => _selectedTargetId = item.id),
                              leading: Icon(
                                selected
                                    ? Icons.radio_button_checked
                                    : Icons.radio_button_off,
                                color: selected
                                    ? Theme.of(context).colorScheme.primary
                                    : const Color(0xFF64748B),
                                size: 20,
                              ),
                              title: Text(
                                item.title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              subtitle: Text(
                                widget.dashboardViewModel.resolveWorkspaceName(
                                  item.projectId,
                                  item.workspaceName,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontSize: 11),
                              ),
                              trailing: StatusBadge(status: item.status),
                            ),
                          );
                        },
                      ),
              ),
              const SizedBox(height: 14),
              Wrap(
                alignment: WrapAlignment.end,
                spacing: 8,
                runSpacing: 8,
                children: [
                  OutlinedButton.icon(
                    onPressed: _submitting ? null : _startNewTaskWithArtifact,
                    icon: const Icon(Icons.add_task, size: 16),
                    label: const Text('New Task with Artifact...'),
                  ),
                  TextButton(
                    onPressed:
                        _submitting ? null : () => Navigator.of(context).pop(),
                    child: const Text('Cancel'),
                  ),
                  FilledButton.icon(
                    onPressed: (_submitting || _selectedTargetId == null)
                        ? null
                        : () => _attachToExisting(candidates),
                    icon: const Icon(Icons.attach_file, size: 16),
                    label: const Text('Attach to Task'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      ),
    );
  }
}
