import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';

class _ActionCopySpec {
  const _ActionCopySpec({
    required this.title,
    required this.description,
    required this.confirmLabel,
    required this.successMessage,
    required this.icon,
    required this.accentColor,
    this.isDestructive = false,
  });

  final String title;
  final String description;
  final String confirmLabel;
  final String successMessage;
  final IconData icon;
  final Color accentColor;
  final bool isDestructive;
}

class TaskActionConfirmDialog extends StatefulWidget {
  const TaskActionConfirmDialog({
    super.key,
    required this.action,
    required this.taskTitle,
    required this.workspaceName,
    required this.taskStatus,
    required this.onExecute,
  });

  final String action;
  final String taskTitle;
  final String workspaceName;
  final String taskStatus;
  final Future<void> Function() onExecute;

  static Future<bool> show(
    BuildContext context, {
    required String action,
    required String taskTitle,
    required String workspaceName,
    required String taskStatus,
    required Future<void> Function() onExecute,
  }) async {
    final result = await showDialog<bool>(
      context: context,
      barrierDismissible: true,
      builder: (_) => TaskActionConfirmDialog(
        action: action,
        taskTitle: taskTitle,
        workspaceName: workspaceName,
        taskStatus: taskStatus,
        onExecute: onExecute,
      ),
    );
    return result == true;
  }

  @override
  State<TaskActionConfirmDialog> createState() =>
      _TaskActionConfirmDialogState();
}

class _TaskActionConfirmDialogState extends State<TaskActionConfirmDialog> {
  bool _isSubmitting = false;
  bool _succeeded = false;
  String? _errorMessage;
  Timer? _autoCloseTimer;

  @override
  void dispose() {
    _autoCloseTimer?.cancel();
    super.dispose();
  }

  _ActionCopySpec _specForAction(BuildContext context) {
    final normalized = widget.action.trim().toLowerCase();
    final st = widget.taskStatus.trim().toLowerCase();
    final isRunning = st == 'running';
    final isQueued = st == 'open' || st == 'queued';
    final primary = Theme.of(context).colorScheme.primary;

    switch (normalized) {
      case 'requeue_top':
      case 'pin_top':
        if (isQueued) {
          return _ActionCopySpec(
            title: 'Move Task to Top (#1)?',
            description:
                'This will move "${widget.taskTitle}" to position #1 at the top of the queue so the next available worker claims it first.',
            confirmLabel: 'Confirm Move to Top',
            successMessage: 'Task moved to position #1.',
            icon: Icons.vertical_align_top_rounded,
            accentColor: primary,
          );
        }
        return _ActionCopySpec(
          title: 'Re-queue Task at Top (#1)?',
          description:
              'This will place "${widget.taskTitle}" back into the active queue at position #1 so an isolated worker runs it next.',
          confirmLabel: 'Confirm Re-queue',
          successMessage: 'Task re-queued at position #1.',
          icon: Icons.replay_rounded,
          accentColor: primary,
        );
      case 'start_top':
        return _ActionCopySpec(
          title: 'Start Task at Top (#1)?',
          description:
              'This will enqueue "${widget.taskTitle}" at position #1 so an isolated worker starts it immediately ahead of other queued tasks.',
          confirmLabel: 'Confirm Start #1',
          successMessage: 'Task started at position #1.',
          icon: Icons.vertical_align_top_rounded,
          accentColor: primary,
        );
      case 'stop':
        if (isRunning) {
          return const _ActionCopySpec(
            title: 'Stop Running Task?',
            description:
                'This will signal the active worker to stop executing this task and move it to STOPPED status. You can restart it later.',
            confirmLabel: 'Confirm Stop',
            successMessage: 'Stop signal sent; task moved to STOPPED.',
            icon: Icons.pause_circle_outline,
            accentColor: Color(0xFFD97706),
          );
        }
        return const _ActionCopySpec(
          title: 'Pause Queued Task?',
          description:
              'This will remove this task from the active queue and place it in STOPPED / paused state until you start it again.',
          confirmLabel: 'Confirm Pause',
          successMessage: 'Task paused and moved to STOPPED.',
          icon: Icons.pause_circle_outline,
          accentColor: Color(0xFFD97706),
        );
      case 'kill':
        return _ActionCopySpec(
          title: 'Force Kill Running Task?',
          description:
              'This will immediately terminate the isolated sandbox process for "${widget.taskTitle}" and mark the active attempt as stopped/killed.',
          confirmLabel: 'Confirm Kill',
          successMessage: 'Kill signal sent to active worker.',
          icon: Icons.stop_circle_outlined,
          accentColor: const Color(0xFFDC2626),
          isDestructive: true,
        );
      case 'cancel':
        return _ActionCopySpec(
          title: 'Cancel Task?',
          description:
              'This will cancel "${widget.taskTitle}" and remove it from execution and the active queue.',
          confirmLabel: 'Confirm Cancel',
          successMessage: 'Task cancelled.',
          icon: Icons.cancel_outlined,
          accentColor: const Color(0xFFDC2626),
          isDestructive: true,
        );
      default:
        return _ActionCopySpec(
          title: 'Confirm Task Action?',
          description:
              'This will execute "$normalized" on "${widget.taskTitle}".',
          confirmLabel: 'Confirm',
          successMessage: 'Task updated successfully.',
          icon: Icons.check_circle_outline,
          accentColor: primary,
        );
    }
  }

  Future<void> _submit() async {
    if (_isSubmitting || _succeeded) return;
    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });
    try {
      await widget.onExecute();
      if (!mounted) return;
      setState(() {
        _isSubmitting = false;
        _succeeded = true;
      });
      _autoCloseTimer?.cancel();
      _autoCloseTimer = Timer(const Duration(milliseconds: 750), () {
        if (mounted) Navigator.of(context).pop(true);
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _isSubmitting = false;
        _errorMessage = err.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final spec = _specForAction(context);
    final screenWidth = MediaQuery.sizeOf(context).width;
    final dialogWidth = math.min(460.0, math.max(280.0, screenWidth - 32.0));

    return PopScope(
      canPop: !_isSubmitting,
      child: Semantics(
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
                  Row(
                    children: [
                      Icon(spec.icon, size: 22, color: spec.accentColor),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Semantics(
                          header: true,
                          child: Text(
                            spec.title,
                            style: const TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF8FAFC),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFFE2E8F0)),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          widget.taskTitle,
                          style: const TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            const Icon(
                              Icons.workspaces_outlined,
                              size: 13,
                              color: Color(0xFF64748B),
                            ),
                            const SizedBox(width: 5),
                            Expanded(
                              child: Text(
                                widget.workspaceName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 12,
                                  color: Color(0xFF475569),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    spec.description,
                    style: const TextStyle(
                      fontSize: 13,
                      height: 1.4,
                      color: Color(0xFF334155),
                    ),
                  ),
                  if (_isSubmitting) ...[
                    const SizedBox(height: 14),
                    const Row(
                      children: [
                        SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2.2),
                        ),
                        SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'Applying action, please wait...',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w500,
                              color: Color(0xFF475569),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                  if (_succeeded) ...[
                    const SizedBox(height: 14),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFECFDF5),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFA7F3D0)),
                      ),
                      child: Row(
                        children: [
                          const Icon(
                            Icons.check_circle_rounded,
                            size: 18,
                            color: Color(0xFF059669),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              spec.successMessage,
                              style: const TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF065F46),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  if (_errorMessage != null) ...[
                    const SizedBox(height: 14),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEF2F2),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFFECACA)),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(
                            Icons.error_outline_rounded,
                            size: 18,
                            color: Color(0xFFDC2626),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _errorMessage!,
                              style: const TextStyle(
                                fontSize: 12.5,
                                color: Color(0xFF991B1B),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      if (!_succeeded)
                        TextButton(
                          onPressed: _isSubmitting
                              ? null
                              : () => Navigator.of(context).pop(false),
                          child: const Text('Cancel'),
                        ),
                      const SizedBox(width: 8),
                      if (_succeeded)
                        FilledButton.icon(
                          onPressed: () {
                            _autoCloseTimer?.cancel();
                            Navigator.of(context).pop(true);
                          },
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFF059669),
                            foregroundColor: Colors.white,
                          ),
                          icon: const Icon(Icons.check, size: 16),
                          label: const Text('Done'),
                        )
                      else
                        FilledButton.icon(
                          onPressed: _isSubmitting ? null : _submit,
                          style: FilledButton.styleFrom(
                            backgroundColor: spec.isDestructive
                                ? const Color(0xFFDC2626)
                                : spec.accentColor,
                            foregroundColor: Colors.white,
                          ),
                          icon: Icon(spec.icon, size: 16),
                          label: Text(
                            _errorMessage != null ? 'Retry' : spec.confirmLabel,
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
