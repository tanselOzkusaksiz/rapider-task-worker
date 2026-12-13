import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rapider_task_manager/data/repositories/task_manager_repository.dart';
import 'package:rapider_task_manager/data/services/rapider_api_service.dart';
import 'package:rapider_task_manager/main.dart';
import 'package:rapider_task_manager/ui/features/auth/login_view.dart';
import 'package:rapider_task_manager/ui/view_models/app_session_view_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('Responsive Task Manager renders Login, Queue, 1m AI History, and Artifacts',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({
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

  test('RapiderApiService falls back to Direct REST when /admin/task-orchestrator/* returns 500',
      () async {
    String encodeJwt(Map<String, dynamic> claims) {
      final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'}))).replaceAll('=', '');
      final payload = base64Url.encode(utf8.encode(jsonEncode(claims))).replaceAll('=', '');
      return '$header.$payload.sig';
    }

    final adminJwt = encodeJwt({
      'userId': 'u-admin',
      'username': 'admin@example.test',
      'personId': 'p-admin',
      'personFullName': 'Admin Operator',
      'scope': ['admin'],
    });
    final nonAdminJwt = encodeJwt({
      'userId': 'u-user',
      'username': 'user@example.test',
      'personId': 'p-user',
      'scope': ['page:read'],
    });

    final requests = <String>[];
    var currentStatus = 'queued';
    final mockClient = MockClient((request) async {
      final path = request.url.path;
      requests.add('${request.method} $path');

      if (path.startsWith('/admin/task-orchestrator/')) {
        return http.Response(
          jsonEncode({
            'error': {'statusCode': 500, 'message': 'Internal Server Error'},
          }),
          500,
        );
      }
      if (path == '/users/login') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final isNonAdmin = body['username'] == 'user@example.test';
        return http.Response(
          jsonEncode({'authenticationToken': isNonAdmin ? nonAdminJwt : adminJwt}),
          200,
        );
      }
      if (path == '/users/people') {
        return http.Response(
          jsonEncode([
            {'id': 'p-admin'},
          ]),
          200,
        );
      }
      if (path == '/users/change-active-person') {
        final auth = request.headers['Authorization'] ?? '';
        return http.Response(jsonEncode({'authenticationToken': auth}), 200);
      }
      if (path == '/users/change-active-project') {
        return http.Response(jsonEncode({'authenticationToken': adminJwt}), 200);
      }
      if (path == '/projects') {
        return http.Response(
          jsonEncode([
            {'id': 'proj-1', 'name': 'Alpha CRM', 'key': 'alpha-crm', 'createdById': 'p-admin'},
          ]),
          200,
        );
      }
      if (path == '/person-projects') {
        return http.Response(
          jsonEncode([
            {'projectId': 'proj-1', 'personId': 'p-admin'},
          ]),
          200,
        );
      }
      if (path == '/work-items' && request.method == 'GET') {
        return http.Response(
          jsonEncode([
            {
              'id': 'wi-1',
              'projectId': 'proj-1',
              'title': 'Existing Direct REST Task',
              'status': currentStatus,
              'priority': 2,
              'queueOrder': 1000,
            },
          ]),
          200,
        );
      }
      if (path == '/work-items' && request.method == 'POST') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body.containsKey('projectId'), isFalse);
        return http.Response(
          jsonEncode({
            'id': 'wi-new',
            'projectId': 'proj-1',
            'title': body['title'],
            'status': body['status'],
            'priority': body['priority'],
          }),
          200,
        );
      }
      if (path == '/work-items/wi-1' && request.method == 'GET') {
        return http.Response(
          jsonEncode({
            'id': 'wi-1',
            'projectId': 'proj-1',
            'title': 'Existing Direct REST Task',
            'status': currentStatus,
            'bodyMarkdown': 'Task details body',
          }),
          200,
        );
      }
      if (path == '/work-items/wi-1' && request.method == 'PATCH') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        currentStatus = (body['status'] ?? currentStatus).toString();
        return http.Response('', 204);
      }
      if (path == '/work-item-events') {
        return http.Response(
          jsonEncode([
            {
              'id': 'ev-1',
              'eventType': 'comment',
              'data': {'bodyMarkdown': 'Started direct REST check', 'actorName': 'Admin'},
            },
          ]),
          200,
        );
      }
      if (path == '/projects/proj-1') {
        return http.Response(jsonEncode({'id': 'proj-1', 'name': 'Alpha CRM'}), 200);
      }
      return http.Response(jsonEncode({}), 200);
    });

    final api = RapiderApiService(client: mockClient);

    // 1. Admin sign-in succeeds via Direct REST fallback
    final session = await api.signIn(
      serverUrl: 'https://dev.api.rappider.com',
      username: 'admin@example.test',
      password: 'secret',
    );
    expect(session.profile.scopes, contains('admin'));
    expect(session.profile.personFullName, 'Admin Operator');

    // 2. Non-admin still rejected with 403
    await expectLater(
      () => api.signIn(
        serverUrl: 'https://dev.api.rappider.com',
        username: 'user@example.test',
        password: 'secret',
      ),
      throwsA(
        isA<RapiderApiException>().having((e) => e.statusCode, 'statusCode', 403),
      ),
    );

    // 3. Overview, createTask, controlTask, fetchTaskDetails all succeed
    final overview = await api.fetchOverview(
      serverUrl: 'https://dev.api.rappider.com',
      token: session.token,
    );
    expect(overview.workspaces.first.name, 'Alpha CRM');
    expect(overview.nextQueue.first.title, 'Existing Direct REST Task');

    final created = await api.createTask(
      serverUrl: 'https://dev.api.rappider.com',
      token: session.token,
      projectId: 'proj-1',
      title: 'Fallback Created Task',
      bodyMarkdown: 'Body',
    );
    expect(created.id, 'wi-new');
    expect(created.projectId, 'proj-1');

    await api.controlTask(
      serverUrl: 'https://dev.api.rappider.com',
      token: session.token,
      workItemId: 'wi-1',
      action: 'stop',
    );
    expect(currentStatus, 'stopped');

    final details = await api.fetchTaskDetails(
      serverUrl: 'https://dev.api.rappider.com',
      token: session.token,
      workItemId: 'wi-1',
    );
    expect(details.workspaceName, 'Alpha CRM');
    expect(details.events.length, 1);
  });

  testWidgets('LoginView hides Server URL and defaults to https://dev.api.rappider.com or custom setting',
      (WidgetTester tester) async {
    expect(
      TaskManagerRepository.defaultServerUrl,
      'https://dev.api.rappider.com',
    );

    SharedPreferences.setMockInitialValues({
      'rapider_server_url': 'http://localhost:8081',
    });
    final repo = TaskManagerRepository();
    final prefs = await repo.loadSessionPrefs();
    expect(prefs.serverUrl, 'https://dev.api.rappider.com');
    expect(prefs.customServerUrl, isNull);

    final customUrl = await repo.saveServerUrlSetting('https://staging.api.rappider.com/');
    expect(customUrl, 'https://staging.api.rappider.com');
    final prefsCustom = await repo.loadSessionPrefs();
    expect(prefsCustom.serverUrl, 'https://staging.api.rappider.com');
    expect(prefsCustom.customServerUrl, 'https://staging.api.rappider.com');

    final resetUrl = await repo.saveServerUrlSetting(null);
    expect(resetUrl, 'https://dev.api.rappider.com');

    final sessionVm = AppSessionViewModel(repository: repo);
    await sessionVm.initialize();
    await tester.pumpWidget(
      MaterialApp(home: LoginView(sessionViewModel: sessionVm)),
    );
    await tester.pumpAndSettle();

    expect(find.text('Rapider Server URL'), findsNothing);
    expect(find.text('Admin Email / Username'), findsOneWidget);
    expect(find.text('Password'), findsOneWidget);
    sessionVm.dispose();
  });
}
