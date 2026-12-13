import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'data/repositories/task_manager_repository.dart';
import 'ui/core/app_theme.dart';
import 'ui/features/auth/login_view.dart';
import 'ui/features/shell/adaptive_shell_view.dart';
import 'ui/view_models/app_session_view_model.dart';
import 'ui/view_models/queue_dashboard_view_model.dart';
import 'ui/view_models/task_detail_view_model.dart';
import 'ui/view_models/worker_fleet_view_model.dart';

SemanticsHandle? _webSemanticsHandle;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  if (kIsWeb) {
    _webSemanticsHandle ??= SemanticsBinding.instance.ensureSemantics();
  }
  runApp(const RapiderTaskManagerApp());
}

class RapiderTaskManagerApp extends StatefulWidget {
  const RapiderTaskManagerApp({super.key, this.repository});

  final TaskManagerRepository? repository;

  @override
  State<RapiderTaskManagerApp> createState() => _RapiderTaskManagerAppState();
}

class _RapiderTaskManagerAppState extends State<RapiderTaskManagerApp> {
  late final TaskManagerRepository _repository;
  late final AppSessionViewModel _sessionViewModel;
  late final QueueDashboardViewModel _dashboardViewModel;
  late final TaskDetailViewModel _detailViewModel;
  late final WorkerFleetViewModel _workerFleetViewModel;

  @override
  void initState() {
    super.initState();
    _repository = widget.repository ?? TaskManagerRepository();
    _sessionViewModel = AppSessionViewModel(repository: _repository);
    _detailViewModel = TaskDetailViewModel(repository: _repository);
    _dashboardViewModel = QueueDashboardViewModel(
      repository: _repository,
      onTaskMutated: (workItemId) {
        if (_detailViewModel.selectedWorkItemId == workItemId) {
          _detailViewModel.refresh(silent: true);
        }
      },
    );
    _workerFleetViewModel = WorkerFleetViewModel(repository: _repository);

    _sessionViewModel.addListener(_syncSessionToViewModels);
    _sessionViewModel.initialize();
  }

  void _syncSessionToViewModels() {
    final url = _sessionViewModel.isAuthenticated ? _sessionViewModel.serverUrl : null;
    final tok = _sessionViewModel.isAuthenticated ? _sessionViewModel.token : null;
    _dashboardViewModel.attachSession(serverUrl: url, token: tok);
    _detailViewModel.attachSession(serverUrl: url, token: tok);
    _workerFleetViewModel.attachSession(serverUrl: url, token: tok);
  }

  @override
  void dispose() {
    _sessionViewModel.removeListener(_syncSessionToViewModels);
    _sessionViewModel.dispose();
    _dashboardViewModel.dispose();
    _detailViewModel.dispose();
    _workerFleetViewModel.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Rapider Task Manager',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: ThemeMode.system,
      home: ListenableBuilder(
        listenable: _sessionViewModel,
        builder: (context, _) {
          if (_sessionViewModel.isInitializing) {
            return const Scaffold(
              body: Center(child: CircularProgressIndicator()),
            );
          }
          if (!_sessionViewModel.isAuthenticated) {
            return LoginView(sessionViewModel: _sessionViewModel);
          }
          return AdaptiveShellView(
            sessionViewModel: _sessionViewModel,
            dashboardViewModel: _dashboardViewModel,
            detailViewModel: _detailViewModel,
            workerFleetViewModel: _workerFleetViewModel,
          );
        },
      ),
    );
  }
}
