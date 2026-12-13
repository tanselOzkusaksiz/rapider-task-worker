import 'package:flutter/material.dart';
import '../../core/app_theme.dart';
import '../../view_models/app_session_view_model.dart';

class AlertsSettingsView extends StatelessWidget {
  const AlertsSettingsView({
    super.key,
    required this.sessionViewModel,
    required this.onOpenTask,
  });

  final AppSessionViewModel sessionViewModel;
  final void Function(String workItemId) onOpenTask;

  Future<void> _editServerUrlSetting(BuildContext context) async {
    final controller = TextEditingController(text: sessionViewModel.serverUrl);
    await showDialog<void>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: const Text('Server URL Setting'),
        content: ConstrainedBox(
          constraints: const BoxConstraints(minWidth: 320, maxWidth: 460),
          child: TextField(
            controller: controller,
            decoration: const InputDecoration(
              labelText: 'Rapider Server URL Override',
              hintText: 'https://dev.api.rappider.com',
              prefixIcon: Icon(Icons.dns_outlined),
            ),
            keyboardType: TextInputType.url,
          ),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              await sessionViewModel.updateServerUrlSetting(null);
              if (dialogCtx.mounted) Navigator.of(dialogCtx).pop();
            },
            child: const Text('Reset to Default'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogCtx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              await sessionViewModel.updateServerUrlSetting(controller.text);
              if (dialogCtx.mounted) Navigator.of(dialogCtx).pop();
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
    controller.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: sessionViewModel,
      builder: (context, _) {
        final profile = sessionViewModel.profile;
        final outbox = sessionViewModel.outbox;
        return RefreshIndicator(
          onRefresh: () => sessionViewModel.refreshOutbox(),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Session & Server Connection',
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        'Admin: ${profile?.displayName ?? '—'} (${profile?.username ?? ''})',
                        style: const TextStyle(fontSize: 13),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Server: ${sessionViewModel.serverUrl} (${sessionViewModel.hasCustomServerUrl ? 'Custom Setting' : 'Environment Default'})',
                        style: const TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                      ),
                      const SizedBox(height: 12),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          OutlinedButton.icon(
                            onPressed: () => _editServerUrlSetting(context),
                            icon: const Icon(Icons.settings_ethernet),
                            label: const Text('Server URL Setting'),
                          ),
                          OutlinedButton.icon(
                            onPressed: () => sessionViewModel.signOut(),
                            icon: const Icon(Icons.logout),
                            label: const Text('Sign Out'),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'Push & Task Outbox Alerts',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                  ),
                  IconButton(
                    onPressed: () => sessionViewModel.refreshOutbox(),
                    icon: const Icon(Icons.refresh),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              if (outbox.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Center(
                      child: Text(
                        'No task alert notifications yet.',
                        style: TextStyle(fontSize: 13, color: Color(0xFF64748B)),
                      ),
                    ),
                  ),
                )
              else
                ...outbox.map((item) {
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Card(
                      child: ListTile(
                        onTap: () => onOpenTask(item.workItemId),
                        leading: const Icon(Icons.notifications_active_outlined),
                        title: Text(
                          item.title,
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        subtitle: Text(
                          item.body,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 12),
                        ),
                        trailing: StatusBadge(status: item.status),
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
