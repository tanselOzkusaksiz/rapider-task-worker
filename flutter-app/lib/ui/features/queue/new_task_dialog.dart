import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import '../../../data/models/orchestrator_models.dart';
import '../../view_models/queue_dashboard_view_model.dart';

class NewTaskDialog extends StatefulWidget {
  const NewTaskDialog({
    super.key,
    required this.dashboardViewModel,
    this.initialProjectId,
    this.initialAttachments = const [],
  });

  final QueueDashboardViewModel dashboardViewModel;
  final String? initialProjectId;
  final List<PendingAttachmentFile> initialAttachments;

  static Future<TaskItem?> show(
    BuildContext context,
    QueueDashboardViewModel dashboardViewModel, {
    String? initialProjectId,
    List<PendingAttachmentFile> initialAttachments = const [],
  }) {
    return showDialog<TaskItem?>(
      context: context,
      builder: (_) => NewTaskDialog(
        dashboardViewModel: dashboardViewModel,
        initialProjectId: initialProjectId,
        initialAttachments: initialAttachments,
      ),
    );
  }

  @override
  State<NewTaskDialog> createState() => _NewTaskDialogState();
}

class _NewTaskDialogState extends State<NewTaskDialog> {
  final _formKey = GlobalKey<FormState>();
  final _titleController = TextEditingController();
  final _bodyController = TextEditingController();
  final _labelsController = TextEditingController();

  String? _selectedProjectId;
  String? _selectedModel;
  int _priority = 2;
  bool _pinToTop = true;
  bool _startImmediately = true;
  bool _showAllWorkspaces = false;
  bool _submitting = false;
  String? _error;
  late final List<PendingAttachmentFile> _attachments = [
    ...widget.initialAttachments,
  ];

  @override
  void initState() {
    super.initState();
    _showAllWorkspaces = widget.dashboardViewModel.workspaceScope == 'all';
    final candidates = _workspaceOptions;
    final preferred = widget.initialProjectId ??
        widget.dashboardViewModel.selectedProjectId;
    if (preferred != null && candidates.any((w) => w.id == preferred)) {
      _selectedProjectId = preferred;
    } else if (candidates.isNotEmpty) {
      _selectedProjectId = candidates.first.id;
    }
  }

  List<WorkspaceInfo> get _workspaceOptions {
    final all = widget.dashboardViewModel.overview?.workspaces ?? const [];
    if (_showAllWorkspaces) return all;
    final mine = all.where((w) => w.isMember).toList();
    return mine.isNotEmpty ? mine : all;
  }

  @override
  void dispose() {
    _titleController.dispose();
    _bodyController.dispose();
    _labelsController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    if (_selectedProjectId == null || _selectedProjectId!.isEmpty) {
      setState(() => _error = 'Please select a target Workspace.');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      final labels = _labelsController.text
          .split(',')
          .map((e) => e.trim())
          .where((e) => e.isNotEmpty)
          .toList();
      final created = await widget.dashboardViewModel.createTask(
        projectId: _selectedProjectId!,
        title: _titleController.text.trim(),
        bodyMarkdown: _bodyController.text.trim(),
        priority: _priority,
        pinToTop: _pinToTop,
        startImmediately: _startImmediately,
        preferredModel: _selectedModel,
        requiredLabels: labels,
      );
      if (_attachments.isNotEmpty && created != null) {
        await widget.dashboardViewModel.attachFilesToTask(
          workItemId: created.id,
          files: _attachments,
          projectId: _selectedProjectId,
        );
      }
      if (mounted) Navigator.of(context).pop(created);
    } catch (err) {
      if (mounted) setState(() => _error = err.toString());
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _pickAttachmentFiles() async {
    final result = await FilePicker.platform.pickFiles(
      allowMultiple: true,
      withData: true,
    );
    if (result == null || !mounted) return;
    setState(() {
      for (final file in result.files) {
        final bytes = file.bytes;
        if (bytes == null) continue;
        _attachments.add(
          PendingAttachmentFile(
            fileName: file.name,
            mimeType: guessMimeTypeFromFileName(file.name),
            bytes: bytes,
          ),
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final workspaces = _workspaceOptions;
    if (_selectedProjectId != null &&
        !workspaces.any((w) => w.id == _selectedProjectId) &&
        workspaces.isNotEmpty) {
      _selectedProjectId = workspaces.first.id;
    }
    final models = widget.dashboardViewModel.overview?.availableModels ?? const [];
    final defaultModel =
        widget.dashboardViewModel.overview?.defaultModel ?? 'gemini-3.8-flash-medium';

    return AlertDialog(
      title: const Text('New Isolated Workspace Task'),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: SingleChildScrollView(
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_error != null) ...[
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEE2E2),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      _error!,
                      style: const TextStyle(color: Color(0xFF991B1B), fontSize: 12),
                    ),
                  ),
                  const SizedBox(height: 12),
                ],
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Target Workspace *',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                    ),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Text('All Workspaces', style: TextStyle(fontSize: 11)),
                        Switch(
                          value: _showAllWorkspaces,
                          onChanged: (v) => setState(() => _showAllWorkspaces = v),
                        ),
                      ],
                    ),
                  ],
                ),
                DropdownButtonFormField<String>(
                  initialValue: _selectedProjectId,
                  isExpanded: true,
                  items: workspaces
                      .map(
                        (w) => DropdownMenuItem(
                          value: w.id,
                          child: Text(
                            w.isMember ? '${w.name} ★' : w.name,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: (val) => setState(() => _selectedProjectId = val),
                  decoration: const InputDecoration(hintText: 'Select Workspace'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _titleController,
                  decoration: const InputDecoration(
                    labelText: 'Task Title *',
                    hintText: 'e.g., 12-Month Best & Worst Case Pipeline Report',
                  ),
                  validator: (v) =>
                      (v == null || v.trim().isEmpty) ? 'Title is required' : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _bodyController,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'Instructions (Markdown)',
                    hintText: 'Describe deliverables, models, or repo updates...',
                    alignLabelWithHint: true,
                  ),
                ),
                const SizedBox(height: 12),
                LayoutBuilder(
                  builder: (context, dialogConstraints) {
                    final useColumn = dialogConstraints.maxWidth < 380;
                    final modelField = DropdownButtonFormField<String?>(
                      initialValue: _selectedModel,
                      isExpanded: true,
                      decoration: const InputDecoration(labelText: 'Model'),
                      items: [
                        DropdownMenuItem<String?>(
                          value: null,
                          child: Text(
                            'Default ($defaultModel)',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        ...models.map(
                          (m) => DropdownMenuItem<String?>(
                            value: m.id,
                            child: Text(m.label, overflow: TextOverflow.ellipsis),
                          ),
                        ),
                      ],
                      onChanged: (v) => setState(() => _selectedModel = v),
                    );
                    final priorityField = DropdownButtonFormField<int>(
                      initialValue: _priority,
                      isExpanded: true,
                      decoration: const InputDecoration(labelText: 'Priority'),
                      items: const [
                        DropdownMenuItem(value: 1, child: Text('P1 Urgent')),
                        DropdownMenuItem(value: 2, child: Text('P2 High')),
                        DropdownMenuItem(value: 3, child: Text('P3 Normal')),
                        DropdownMenuItem(value: 4, child: Text('P4 Low')),
                      ],
                      onChanged: (v) => setState(() => _priority = v ?? 2),
                    );
                    if (useColumn) {
                      return Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          modelField,
                          const SizedBox(height: 12),
                          priorityField,
                        ],
                      );
                    }
                    return Row(
                      children: [
                        Expanded(child: modelField),
                        const SizedBox(width: 10),
                        SizedBox(width: 140, child: priorityField),
                      ],
                    );
                  },
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _labelsController,
                  decoration: const InputDecoration(
                    labelText: 'Required Worker Labels (optional)',
                    hintText: 'macos, agy, node',
                  ),
                ),
                const SizedBox(height: 8),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  visualDensity: VisualDensity.compact,
                  title: const Text('Pin to Top (#1)', style: TextStyle(fontSize: 13)),
                  subtitle: const Text(
                    'Execute ahead of queued tasks',
                    style: TextStyle(fontSize: 11),
                  ),
                  value: _pinToTop,
                  onChanged: (v) => setState(() => _pinToTop = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  visualDensity: VisualDensity.compact,
                  title: const Text('Start Immediately', style: TextStyle(fontSize: 13)),
                  subtitle: const Text(
                    'Turn off to save as Draft and start manually later',
                    style: TextStyle(fontSize: 11),
                  ),
                  value: _startImmediately,
                  onChanged: (v) => setState(() => _startImmediately = v),
                ),
                const SizedBox(height: 8),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Attachments (${_attachments.length})',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    OutlinedButton.icon(
                      onPressed: _submitting ? null : _pickAttachmentFiles,
                      icon: const Icon(Icons.attach_file, size: 15),
                      label: const Text('Attach File'),
                    ),
                  ],
                ),
                if (_attachments.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: _attachments
                        .asMap()
                        .entries
                        .map(
                          (entry) => InputChip(
                            avatar: const Icon(Icons.insert_drive_file_outlined, size: 15),
                            label: Text(
                              entry.value.fileName,
                              style: const TextStyle(fontSize: 11),
                            ),
                            onDeleted: _submitting
                                ? null
                                : () => setState(() => _attachments.removeAt(entry.key)),
                          ),
                        )
                        .toList(),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _submitting ? null : () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton.icon(
          onPressed: _submitting ? null : _submit,
          icon: Icon(_startImmediately ? Icons.play_arrow : Icons.save_outlined),
          label: Text(_startImmediately ? 'Enqueue Task' : 'Save Draft'),
        ),
      ],
    );
  }
}
