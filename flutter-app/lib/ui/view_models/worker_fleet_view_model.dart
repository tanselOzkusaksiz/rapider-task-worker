import 'package:flutter/foundation.dart';
import '../../data/models/orchestrator_models.dart';
import '../../data/repositories/task_manager_repository.dart';

class WorkerFleetViewModel extends ChangeNotifier {
  WorkerFleetViewModel({required TaskManagerRepository repository})
      : _repository = repository;

  final TaskManagerRepository _repository;

  String? _serverUrl;
  String? _token;

  List<WorkerNode> _workers = const [];
  List<WorkerNode> get workers => _workers;

  bool _isLoading = false;
  bool get isLoading => _isLoading;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  void attachSession({required String? serverUrl, required String? token}) {
    final changed = _serverUrl != serverUrl || _token != token;
    _serverUrl = serverUrl;
    _token = token;
    if (_serverUrl == null || _token == null || _token!.isEmpty) {
      _workers = const [];
      return;
    }
    if (changed) {
      refresh();
    }
  }

  Future<void> refresh({bool silent = false}) async {
    if (_serverUrl == null || _token == null || _token!.isEmpty) return;
    if (!silent) {
      _isLoading = true;
      _errorMessage = null;
      notifyListeners();
    }
    try {
      _workers = await _repository.getWorkers(
        serverUrl: _serverUrl!,
        token: _token!,
      );
      _errorMessage = null;
    } catch (err) {
      if (!silent) _errorMessage = err.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<void> setWorkerDrain(String workerId, bool draining) async {
    if (_serverUrl == null || _token == null) return;
    await _repository.setWorkerDrain(
      serverUrl: _serverUrl!,
      token: _token!,
      workerId: workerId,
      draining: draining,
    );
    await refresh(silent: true);
  }
}
