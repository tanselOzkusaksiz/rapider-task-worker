import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rapider_task_manager/data/models/orchestrator_models.dart';
import 'package:rapider_task_manager/data/repositories/task_manager_repository.dart';
import 'package:rapider_task_manager/data/services/rapider_api_service.dart';
import 'package:rapider_task_manager/main.dart';
import 'package:rapider_task_manager/ui/core/task_markdown_view.dart';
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

  testWidgets('Full-width toggles, TaskMarkdownView, and Copy buttons work cleanly',
      (WidgetTester tester) async {
    const rawPrompt = '''
## Task Description
Generate report.

<untrusted_user_request>
> Create Account Executive Report
</untrusted_user_request>
''';
    expect(sanitizeTaskMarkdown(rawPrompt), isNot(contains('<untrusted_user_request>')));
    expect(sanitizeTaskMarkdown(rawPrompt), contains('Create Account Executive Report'));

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
            'state': {'maxConcurrent': 5, 'paused': false, 'hardPaused': false},
            'metrics': {'activeCount': 0, 'maxConcurrent': 5, 'totalQueuedCount': 1, 'draftCount': 0, 'onlineWorkersCount': 0},
            'activeTasks': [],
            'nextQueue': [
              {
                'id': 'task-md-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Markdown Full Width Task',
                'status': 'queued',
                'rank': 1,
              },
            ],
            'draftTasks': [],
            'workspaces': [{'id': 'proj-1', 'name': 'Alpha CRM', 'isMember': true}],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/tasks/task-md-1')) {
        return http.Response(
          jsonEncode({
            'ok': true,
            'workItem': {
              'id': 'task-md-1',
              'projectId': 'proj-1',
              'title': 'Markdown Full Width Task',
              'status': 'queued',
              'bodyMarkdown': rawPrompt,
            },
            'workspaceName': 'Alpha CRM',
            'attempts': [],
            'aiHistory': [],
            'events': [],
            'deliverables': [
              {
                'id': 'file-1',
                'name': 'report.md',
                'mimeType': 'text/markdown',
                'extension': 'md',
                'size': 256,
              },
            ],
          }),
          200,
        );
      }
      return http.Response(jsonEncode({'ok': true, 'history': [], 'workers': [], 'notifications': []}), 200);
    });

    final repo = TaskManagerRepository(apiService: RapiderApiService(client: mockClient));
    await tester.binding.setSurfaceSize(const Size(1280, 800));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Markdown Full Width Task'));
    await tester.pumpAndSettle();

    // Markdown rendered + Card Copy button + Copy Task Id / Copy Workspace Id in Overview section (not in toolbar)
    expect(find.text('Task Description'), findsOneWidget);
    expect(find.text('Copy Overview & Comments'), findsNothing);
    expect(find.text('Copy'), findsOneWidget);
    expect(find.byTooltip('Copy Task UUID'), findsNothing);
    expect(find.text('TASK & WORKSPACE'), findsOneWidget);
    expect(find.text('Copy Task Id'), findsOneWidget);
    expect(find.text('Copy Workspace Id'), findsOneWidget);

    // Toggle Full Width Detail -> hides Queue list
    await tester.tap(find.byTooltip('Full Width Detail'));
    await tester.pumpAndSettle();
    expect(find.text('Queued Tasks (1)'), findsNothing);
    expect(find.byTooltip('Full Width List'), findsOneWidget);

    // Toggle Full Width List -> hides Detail pane and shows Queue list
    await tester.tap(find.byTooltip('Full Width List'));
    await tester.pumpAndSettle();
    expect(find.text('Queued Tasks (1)'), findsOneWidget);
    expect(find.text('TASK PROMPT & CONTEXT'), findsNothing);

    // Restore Split View
    await tester.tap(find.byTooltip('Split View'));
    await tester.pumpAndSettle();
    expect(find.text('Queued Tasks (1)'), findsOneWidget);
    expect(find.text('TASK PROMPT & CONTEXT'), findsOneWidget);

    // Artifacts tab shows Preview, Download, and Reattach buttons
    await tester.ensureVisible(find.text('Artifacts'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Artifacts'));
    await tester.pumpAndSettle();
    expect(find.text('Download'), findsOneWidget);
    expect(find.text('Reattach'), findsOneWidget);
  });

  test('RapiderApiService.attachFilesToTask works in primary and 500 Direct-REST fallback modes',
      () async {
    final file = PendingAttachmentFile(
      fileName: 'summary.md',
      mimeType: 'text/markdown',
      bytes: Uint8List.fromList(utf8.encode('# Hello')),
    );

    // 1. Primary admin endpoint
    final primaryClient = MockClient((request) async {
      expect(request.url.path, '/admin/task-orchestrator/tasks/wi-1/deliverables');
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      expect(body['attachToWorkItem'], isTrue);
      return http.Response(
        jsonEncode({
          'ok': true,
          'attachedFiles': [
            {'id': 'pf-1', 'name': 'summary.md', 'mimeType': 'text/markdown', 'size': 7},
          ],
        }),
        200,
      );
    });
    final primaryApi = RapiderApiService(client: primaryClient);
    final res1 = await primaryApi.attachFilesToTask(
      serverUrl: 'https://dev.api.rappider.com',
      token: 'tok',
      workItemId: 'wi-1',
      files: [file],
    );
    expect(res1.length, 1);
    expect(res1.first.id, 'pf-1');

    // 2. Direct-REST fallback when admin endpoint returns 500
    var patchedContextRefs = <dynamic>[];
    final fallbackClient = MockClient((request) async {
      final path = request.url.path;
      if (path.startsWith('/admin/task-orchestrator/')) {
        return http.Response(jsonEncode({'error': {'message': '500'}}), 500);
      }
      if (path == '/work-items/wi-2' && request.method == 'GET') {
        return http.Response(
          jsonEncode({'id': 'wi-2', 'projectId': 'proj-1', 'contextRefs': []}),
          200,
        );
      }
      if (path == '/users/change-active-project') {
        return http.Response(jsonEncode({'authenticationToken': 'proj-tok'}), 200);
      }
      if (path == '/project-folders') {
        return http.Response(
          jsonEncode([{'id': 'folder-1', 'name': 'Task Outputs', 'isDeleted': false}]),
          200,
        );
      }
      if (path == '/project-files/upload-files/folder-1') {
        return http.Response(
          jsonEncode([{'id': 'pf-2', 'name': 'summary.md', 'path': 'project/proj-1/summary.md'}]),
          200,
        );
      }
      if (path == '/work-items/wi-2' && request.method == 'PATCH') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        patchedContextRefs = body['contextRefs'] as List<dynamic>;
        return http.Response('', 204);
      }
      return http.Response(jsonEncode({}), 200);
    });
    final fallbackApi = RapiderApiService(client: fallbackClient);
    final res2 = await fallbackApi.attachFilesToTask(
      serverUrl: 'https://dev.api.rappider.com',
      token: 'tok',
      workItemId: 'wi-2',
      files: [file],
    );
    expect(res2.length, 1);
    expect(res2.first.id, 'pf-2');
    expect(patchedContextRefs.length, 1);
  });

  testWidgets('Top-bar All Workspaces / Selected Workspace toggle and WorkspaceSelectorPage work',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({
      'rapider_admin_jwt': 'mock-admin-jwt',
    });

    final requestedProjectIds = <String?>[];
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
        final pid = request.url.queryParameters['projectId'];
        requestedProjectIds.add(pid);
        final allTasks = [
          {
            'id': 't-alpha',
            'projectId': 'proj-1',
            'workspaceName': 'Alpha CRM',
            'title': 'Alpha CRM Task',
            'status': 'queued',
            'rank': 1,
          },
          {
            'id': 't-beta',
            'projectId': 'proj-2',
            'workspaceName': 'Beta ERP',
            'title': 'Beta ERP Task',
            'status': 'queued',
            'rank': 2,
          },
        ];
        final scoped = pid == null
            ? allTasks
            : allTasks.where((t) => t['projectId'] == pid).toList();
        return http.Response(
          jsonEncode({
            'state': {'maxConcurrent': 5, 'paused': false, 'hardPaused': false},
            'metrics': {
              'activeCount': 0,
              'maxConcurrent': 5,
              'totalQueuedCount': scoped.length,
              'draftCount': 0,
              'onlineWorkersCount': 0,
            },
            'activeTasks': [],
            'nextQueue': scoped,
            'draftTasks': [],
            'workspaces': [
              {'id': 'proj-1', 'name': 'Alpha CRM', 'key': 'alpha', 'isMember': true},
              {'id': 'proj-2', 'name': 'Beta ERP', 'key': 'beta', 'isMember': false},
            ],
          }),
          200,
        );
      }
      return http.Response(
        jsonEncode({'ok': true, 'history': [], 'workers': [], 'notifications': []}),
        200,
      );
    });

    final repo = TaskManagerRepository(apiService: RapiderApiService(client: mockClient));
    await tester.binding.setSurfaceSize(const Size(1280, 800));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    // Top bar shows All Workspaces, Select a Workspace, and Choose Workspace icon
    expect(find.text('All Workspaces'), findsOneWidget);
    expect(find.text('Select a Workspace'), findsOneWidget);
    expect(find.byTooltip('Choose Workspace'), findsOneWidget);
    expect(find.text('Alpha CRM Task'), findsOneWidget);
    expect(find.text('Beta ERP Task'), findsOneWidget);

    // Open Choose Workspace page, verify raw IDs are hidden + Copy Workspace UUID icon exists
    await tester.tap(find.byTooltip('Choose Workspace'));
    await tester.pumpAndSettle();
    expect(find.text('Select Workspace'), findsOneWidget);
    expect(find.textContaining('proj-1'), findsNothing);
    expect(find.byTooltip('Copy Workspace UUID'), findsWidgets);
    await tester.enterText(find.byType(TextField), 'Beta');
    await tester.pumpAndSettle();
    expect(find.text('Beta ERP'), findsOneWidget);
    await tester.tap(find.text('Beta ERP'));
    await tester.pumpAndSettle();

    // Top bar now shows Beta ERP as selected workspace and filters tasks
    expect(find.text('Beta ERP'), findsWidgets);
    expect(find.text('Beta ERP Task'), findsOneWidget);
    expect(find.text('Alpha CRM Task'), findsNothing);
    expect(requestedProjectIds.last, 'proj-2');

    // Toggle back to All Workspaces -> both tasks return, Beta ERP stays remembered
    await tester.tap(find.text('All Workspaces'));
    await tester.pumpAndSettle();
    expect(find.text('Alpha CRM Task'), findsOneWidget);
    expect(find.text('Beta ERP Task'), findsOneWidget);
    expect(requestedProjectIds.last, isNull);
    expect(find.text('Beta ERP'), findsWidgets);

    // Tap Beta ERP on the top SegmentedButton toggle -> switches right back to Beta ERP
    await tester.tap(
      find.descendant(
        of: find.byType(SegmentedButton<String>),
        matching: find.text('Beta ERP'),
      ),
    );
    await tester.pumpAndSettle();
    expect(requestedProjectIds.last, 'proj-2');
    expect(find.text('Alpha CRM Task'), findsNothing);
  });

  testWidgets(
      'NewTaskDialog and ReattachArtifactDialog open cleanly in debug mode without intrinsic dimension errors',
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
              'defaultModel': 'gemini-3.8-flash-medium',
            },
            'availableModels': [
              {'id': 'gemini-3.8-flash-medium', 'label': 'Gemini 3.8 Flash'},
              {'id': 'gemini-3.8-flash-medium', 'label': 'Duplicate Model'},
            ],
            'metrics': {
              'activeCount': 0,
              'maxConcurrent': 5,
              'totalQueuedCount': 2,
              'draftCount': 0,
              'onlineWorkersCount': 0,
            },
            'activeTasks': [],
            'nextQueue': [
              {
                'id': 'wi-art-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Task With Artifact',
                'status': 'queued',
                'rank': 1,
              },
              {
                'id': 'wi-art-2',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Target Follow-up Task',
                'status': 'queued',
                'rank': 2,
              },
            ],
            'draftTasks': [],
            'workspaces': [
              {'id': 'proj-1', 'name': 'Alpha CRM', 'isMember': true},
              {'id': 'proj-1', 'name': 'Alpha CRM Dup', 'isMember': true},
            ],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/tasks/wi-art-1')) {
        return http.Response(
          jsonEncode({
            'ok': true,
            'workItem': {
              'id': 'wi-art-1',
              'projectId': 'proj-1',
              'title': 'Task With Artifact',
              'status': 'queued',
            },
            'workspaceName': 'Alpha CRM',
            'attempts': [],
            'aiHistory': [],
            'events': [],
            'deliverables': [
              {
                'id': 'file-99',
                'name': 'analysis.md',
                'mimeType': 'text/markdown',
                'extension': 'md',
                'size': 128,
              },
            ],
          }),
          200,
        );
      }
      return http.Response(
        jsonEncode({'ok': true, 'history': [], 'workers': [], 'notifications': []}),
        200,
      );
    });

    final repo = TaskManagerRepository(apiService: RapiderApiService(client: mockClient));
    await tester.binding.setSurfaceSize(const Size(1024, 768));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    // 1. Open NewTaskDialog from top AppBar button
    await tester.tap(find.text('New Task').first);
    await tester.pumpAndSettle();
    expect(find.text('New Isolated Workspace Task'), findsOneWidget);
    expect(find.text('Task Title *'), findsOneWidget);
    expect(find.text('Enqueue Task'), findsOneWidget);

    await tester.tap(find.text('Cancel').last);
    await tester.pumpAndSettle();
    expect(find.text('New Isolated Workspace Task'), findsNothing);

    // 2. Open ReattachArtifactDialog cleanly with candidate tasks
    await tester.tap(find.text('Task With Artifact'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Artifacts'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Artifacts'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Reattach'));
    await tester.pumpAndSettle();
    expect(find.text('Reattach Artifact to Task'), findsOneWidget);
    expect(
      find.descendant(
        of: find.byType(Dialog),
        matching: find.text('Target Follow-up Task'),
      ),
      findsOneWidget,
    );

    await tester.tap(find.text('Cancel').last);
    await tester.pumpAndSettle();
  });

  testWidgets(
      'TaskActionConfirmDialog shows explanation, Cancel, spinner, error on failure, and success on confirm',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({
      'rapider_admin_jwt': 'mock-admin-jwt',
    });

    var controlCalls = 0;
    var failNextControl = false;
    Completer<http.Response>? pendingControl;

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
              'defaultModel': 'gemini-3.8-flash-medium',
            },
            'availableModels': [],
            'metrics': {
              'activeCount': 0,
              'maxConcurrent': 5,
              'totalQueuedCount': 1,
              'draftCount': 0,
              'onlineWorkersCount': 0,
            },
            'activeTasks': [],
            'nextQueue': [
              {
                'id': 'wi-confirm-1',
                'projectId': 'proj-1',
                'workspaceName': 'Alpha CRM',
                'title': 'Confirm Action Task',
                'status': 'queued',
                'rank': 1,
              },
            ],
            'draftTasks': [],
            'workspaces': [
              {'id': 'proj-1', 'name': 'Alpha CRM', 'isMember': true},
            ],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/tasks/wi-confirm-1')) {
        return http.Response(
          jsonEncode({
            'ok': true,
            'workItem': {
              'id': 'wi-confirm-1',
              'projectId': 'proj-1',
              'title': 'Confirm Action Task',
              'status': 'queued',
              'bodyMarkdown': 'Confirm dialog body.',
            },
            'workspaceName': 'Alpha CRM',
            'attempts': [],
            'aiHistory': [],
            'events': [],
            'deliverables': [],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/tasks/wi-confirm-1/control') ||
          (path == '/work-items/wi-confirm-1' && request.method == 'PATCH')) {
        if (path.endsWith('/control')) controlCalls++;
        if (pendingControl != null) {
          return pendingControl.future;
        }
        if (failNextControl) {
          return http.Response(
            jsonEncode({'error': {'message': 'Backend temporary error'}}),
            500,
          );
        }
        return http.Response(jsonEncode({'ok': true}), 200);
      }
      return http.Response(
        jsonEncode({'ok': true, 'history': [], 'workers': [], 'notifications': []}),
        200,
      );
    });

    final repo =
        TaskManagerRepository(apiService: RapiderApiService(client: mockClient));
    await tester.binding.setSurfaceSize(const Size(1200, 800));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Confirm Action Task'));
    await tester.pumpAndSettle();

    // 1. Click Pause in TaskDetailView toolbar -> opens modal, Cancel aborts cleanly
    await tester.tap(find.byTooltip('Pause'));
    await tester.pumpAndSettle();
    expect(find.text('Pause Queued Task?'), findsOneWidget);
    expect(find.text('Confirm Pause'), findsOneWidget);
    await tester.tap(
      find.descendant(of: find.byType(Dialog), matching: find.text('Cancel')),
    );
    await tester.pumpAndSettle();
    expect(controlCalls, 0);
    expect(find.text('Pause Queued Task?'), findsNothing);

    // 2. Re-open Pause -> Confirm -> shows spinner while in-flight, then error on 500
    failNextControl = true;
    pendingControl = Completer<http.Response>();
    await tester.tap(find.byTooltip('Pause'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Confirm Pause'));
    await tester.pump();
    expect(
      find.descendant(
        of: find.byType(Dialog),
        matching: find.byType(CircularProgressIndicator),
      ),
      findsOneWidget,
    );
    expect(find.text('Applying action, please wait...'), findsOneWidget);

    pendingControl.complete(
      http.Response(
        jsonEncode({'error': {'message': 'Backend temporary error'}}),
        500,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Backend temporary error'), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);
    expect(controlCalls, 1);

    // 3. Click Retry -> succeeds -> shows success message and auto-closes cleanly
    failNextControl = false;
    pendingControl = null;
    await tester.tap(find.text('Retry'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(
      find.text('Task paused and moved to STOPPED.'),
      findsOneWidget,
    );
    await tester.pump(const Duration(milliseconds: 800));
    await tester.pumpAndSettle();
    expect(find.text('Pause Queued Task?'), findsNothing);
    expect(controlCalls, 2);
  });

  testWidgets(
      'Queue and History paginate in batches of 20 with Load More and server-side search',
      (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({
      'rapider_admin_jwt': 'mock-admin-jwt',
    });

    final allQueued = List.generate(
      23,
      (i) => {
        'id': 'q-${i + 1}',
        'projectId': 'proj-1',
        'workspaceName': 'Alpha CRM',
        'title': 'Queued Task ${(i + 1).toString().padLeft(2, '0')}',
        'status': 'queued',
        'rank': i + 1,
      },
    );
    final allHistory = List.generate(
      22,
      (i) => {
        'id': 'h-${i + 1}',
        'projectId': 'proj-1',
        'workspaceName': 'Alpha CRM',
        'title': 'History Task ${(i + 1).toString().padLeft(2, '0')}',
        'status': 'completed',
      },
    );

    final recordedOverviewParams = <Map<String, String>>[];
    final recordedHistoryParams = <Map<String, String>>[];

    final mockClient = MockClient((request) async {
      final path = request.url.path;
      final qp = request.url.queryParameters;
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
        recordedOverviewParams.add(qp);
        final limit = int.tryParse(qp['queueLimit'] ?? '20') ?? 20;
        final skip = int.tryParse(qp['queueSkip'] ?? '0') ?? 0;
        final search = (qp['search'] ?? '').trim().toLowerCase();
        final filtered = search.isEmpty
            ? allQueued
            : allQueued
                .where((t) =>
                    t['title'].toString().toLowerCase().contains(search))
                .toList();
        final slice = filtered.skip(skip).take(limit).toList();
        return http.Response(
          jsonEncode({
            'state': {
              'maxConcurrent': 5,
              'paused': false,
              'hardPaused': false,
              'defaultModel': 'gemini-3.8-flash-medium',
            },
            'availableModels': [],
            'metrics': {
              'activeCount': 0,
              'maxConcurrent': 5,
              'totalQueuedCount': filtered.length,
              'draftCount': 0,
              'onlineWorkersCount': 0,
            },
            'queuePagination': {
              'limit': limit,
              'skip': skip,
              'totalCount': filtered.length,
              'hasMore': skip + slice.length < filtered.length,
            },
            'draftPagination': {
              'limit': 20,
              'skip': 0,
              'totalCount': 0,
              'hasMore': false,
            },
            'activeTasks': [],
            'nextQueue': slice,
            'draftTasks': [],
            'workspaces': [
              {'id': 'proj-1', 'name': 'Alpha CRM', 'isMember': true},
            ],
          }),
          200,
        );
      }
      if (path.endsWith('/admin/task-orchestrator/history')) {
        recordedHistoryParams.add(qp);
        final limit = int.tryParse(qp['limit'] ?? '20') ?? 20;
        final skip = int.tryParse(qp['skip'] ?? '0') ?? 0;
        final search = (qp['search'] ?? '').trim().toLowerCase();
        final filtered = search.isEmpty
            ? allHistory
            : allHistory
                .where((t) =>
                    t['title'].toString().toLowerCase().contains(search))
                .toList();
        final slice = filtered.skip(skip).take(limit).toList();
        return http.Response(
          jsonEncode({
            'count': slice.length,
            'totalCount': filtered.length,
            'limit': limit,
            'skip': skip,
            'hasMore': skip + slice.length < filtered.length,
            'history': slice,
          }),
          200,
        );
      }
      return http.Response(
        jsonEncode({'ok': true, 'workers': [], 'notifications': []}),
        200,
      );
    });

    final repo =
        TaskManagerRepository(apiService: RapiderApiService(client: mockClient));
    await tester.binding.setSurfaceSize(const Size(1280, 800));
    await tester.pumpWidget(RapiderTaskManagerApp(repository: repo));
    await tester.pumpAndSettle();

    Finder verticalScrollable() => find
        .byWidgetPredicate(
          (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
        )
        .first;

    // Queue page 1 uses queueLimit=20 and shows Load More (20 of 23)
    expect(recordedOverviewParams.first['queueLimit'], '20');
    expect(recordedOverviewParams.first['queueSkip'], '0');
    expect(find.text('Queued Tasks (20 of 23)'), findsOneWidget);
    final loadMoreQueueBtn = find.text('Load More (20 of 23)');
    await tester.scrollUntilVisible(
      loadMoreQueueBtn,
      500,
      scrollable: verticalScrollable(),
    );
    await tester.pumpAndSettle();
    await tester.tap(loadMoreQueueBtn);
    await tester.pumpAndSettle();
    expect(recordedOverviewParams.last['queueSkip'], '20');
    expect(recordedOverviewParams.last['queueLimit'], '20');
    expect(find.text('Queued Task 23'), findsOneWidget);

    // Scroll back up to search bar, verify total header, then search -> backend search with skip=0 and limit=20
    await tester.scrollUntilVisible(
      find.byType(TextField),
      -400,
      scrollable: verticalScrollable(),
    );
    await tester.pumpAndSettle();
    expect(find.text('Queued Tasks (23)'), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, 'Task 22');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    expect(recordedOverviewParams.last['search'], 'Task 22');
    expect(recordedOverviewParams.last['queueSkip'], '0');
    expect(find.text('Queued Tasks (1)'), findsOneWidget);
    expect(find.text('Queued Task 22'), findsOneWidget);

    // Clear search and switch to History -> shows 20 of 22 + Load More
    await tester.tap(find.text('Clear all'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.history));
    await tester.pumpAndSettle();
    expect(recordedHistoryParams.first['limit'], '20');
    expect(find.text('Showing 20 of 22 tasks'), findsOneWidget);
    final loadMoreHistBtn = find.text('Load More (20 of 22)');
    await tester.scrollUntilVisible(
      loadMoreHistBtn,
      500,
      scrollable: verticalScrollable(),
    );
    await tester.pumpAndSettle();
    await tester.tap(loadMoreHistBtn);
    await tester.pumpAndSettle();
    expect(recordedHistoryParams.last['skip'], '20');
    await tester.scrollUntilVisible(
      find.text('History (22)'),
      -400,
      scrollable: verticalScrollable(),
    );
    await tester.pumpAndSettle();
    expect(find.text('History (22)'), findsOneWidget);
  });
}
