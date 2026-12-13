import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rapider_task_manager/data/repositories/task_manager_repository.dart';
import 'package:rapider_task_manager/data/services/rapider_api_service.dart';
import 'package:rapider_task_manager/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('Responsive Task Manager renders Login, Queue, 1m AI History, and Artifacts',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({
      'rapider_server_url': 'http://localhost:8081',
      'rapider_admin_jwt': 'mock-admin-jwt',
    });

    final mockClient = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/admin/task-orchestrator/me')) {
        return http.Response(
          jsonEncode({
            'ok': true,
            'isAdmin': true,
            'userId': 'u-1',
            'username': 'admin@example.test',
            'personFullName': 'Admin Operator',
            'scopes': ['admin'],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/overview')) {
        return http.Response(
          jsonEncode({
            'state': {
              'maxConcurrent': 5,
              'paused': false,
              'hardPaused': false,
              'defaultModel': 'gemini-4-hydrogen-high',
              'workers': [
                {
                  'workerId': 'macbook-pro-1',
                  'hostname': 'macbook',
                  'platform': 'darwin',
                  'pid': 1234,
                  'activeCount': 1,
                  'maxConcurrency': 5,
                  'labels': ['macos', 'agy'],
                  'draining': false,
                  'status': 'online',
                },
              ],
            },
            'availableModels': [
              {'id': 'gemini-4-hydrogen-high', 'label': 'Gemini 4 Hydrogen (High)'},
            ],
            'metrics': {
              'activeCount': 1,
              'maxConcurrent': 5,
              'totalQueuedCount': 1,
              'draftCount': 1,
              'onlineWorkersCount': 1,
            },
            'activeTasks': [
              {
                'id': 'task-run-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Pipeline Forecast Report',
                'status': 'running',
                'execution': {
                  'id': 'run-1',
                  'workItemId': 'task-run-1',
                  'projectId': 'proj-1',
                  'status': 'running',
                  'workerId': 'macbook-pro-1',
                  'attemptNo': 1,
                  'isStuckSuspected': true,
                  'aiHistory': [
                    {
                      'index': 1,
                      'timestamp': '2026-12-12T10:01:00Z',
                      'elapsedSeconds': 60,
                      'phase': 'analyzing',
                      'activityState': 'possibly_stuck',
                      'summary': 'Waiting on downstream query for 120s.',
                    },
                  ],
                },
              },
            ],
            'nextQueue': [
              {
                'id': 'task-q-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Queued Sync Task',
                'status': 'queued',
                'rank': 1,
              },
            ],
            'draftTasks': [
              {
                'id': 'task-d-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Draft Monthly Audit',
                'status': 'draft',
              },
            ],
            'workspaces': [
              {'id': 'proj-1', 'name': 'Alpha CRM', 'isMember': true},
            ],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/history')) {
        return http.Response(jsonEncode({'count': 0, 'history': []}), 200);
      }
      if (path.endsWith('/admin/task-orchestrator/tasks/task-run-1')) {
        return http.Response(
          jsonEncode({
            'ok': true,
            'workItem': {
              'id': 'task-run-1',
              'projectId': 'proj-1',
              'title': 'Pipeline Forecast Report',
              'status': 'running',
              'bodyMarkdown': 'Generate pipeline forecast.',
            },
            'workspaceName': 'Alpha CRM',
            'attempts': [
              {
                'id': 'run-1',
                'workItemId': 'task-run-1',
                'projectId': 'proj-1',
                'status': 'running',
                'workerId': 'macbook-pro-1',
                'attemptNo': 1,
                'isStuckSuspected': true,
                'aiHistory': [
                  {
                    'index': 1,
                    'timestamp': '2026-12-12T10:01:00Z',
                    'elapsedSeconds': 60,
                    'phase': 'analyzing',
                    'activityState': 'possibly_stuck',
                    'summary': 'Waiting on downstream query for 120s.',
                  },
                ],
              },
            ],
            'aiHistory': [],
            'events': [],
            'deliverables': [
              {
                'id': 'file-1',
                'name': 'forecast.md',
                'mimeType': 'text/markdown',
                'extension': 'md',
                'size': 512,
              },
            ],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/notifications/outbox')) {
        return http.Response(jsonEncode({'ok': true, 'notifications': []}), 200);
      }
      if (path.endsWith('/admin/task-orchestrator/workers')) {
        return http.Response(jsonEncode({'ok': true, 'workers': []}), 200);
      }
      return http.Response(jsonEncode({'ok': true}), 200);
    });

    final repo = TaskManagerRepository(
      apiService: RapiderApiService(client: mockClient),
    );

    // 1. Test macOS Desktop 3-pane layout (1360x900)
    await tester.binding.setSurfaceSize(const Size(1360, 900));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    expect(find.text('Pipeline Forecast Report'), findsOneWidget);
    expect(find.text('Queued Sync Task'), findsOneWidget);
    expect(find.text('Draft Monthly Audit'), findsOneWidget);
    expect(find.text('POSSIBLY STUCK'), findsOneWidget);

    // Tap running task to populate right inspector pane on desktop
    await tester.tap(find.text('Pipeline Forecast Report'));
    await tester.pumpAndSettle();
    expect(find.text('AI History (1m)'), findsOneWidget);
    expect(find.text('Artifacts'), findsOneWidget);

    // 2. Test iPhone compact layout (390x844) renders bottom NavigationBar without overflow
    await tester.binding.setSurfaceSize(const Size(390, 844));
    await tester.pumpAndSettle();
    expect(find.byType(NavigationBar), findsOneWidget);

    // 3. Test iPad Portrait layout (820x1180) renders NavigationRail without overflow
    await tester.binding.setSurfaceSize(const Size(820, 1180));
    await tester.pumpAndSettle();
    expect(find.byType(NavigationRail), findsOneWidget);
  });
}
