import 'dart:async';
import 'package:flutter/foundation.dart';
import '../../data/models/orchestrator_models.dart';
import '../../data/repositories/task_manager_repository.dart';
import '../../data/services/rapider_api_service.dart';

class AppSessionViewModel extends ChangeNotifier {
  AppSessionViewModel({required TaskManagerRepository repository})
      : _repository = repository;

  final TaskManagerRepository _repository;

  String _serverUrl = TaskManagerRepository.defaultServerUrl;
  String get serverUrl => _serverUrl;

  String? _token;
  String? get token => _token;

  AdminProfile? _profile;
  AdminProfile? get profile => _profile;

  bool _isInitializing = true;
  bool get isInitializing => _isInitializing;

  bool _isSigningIn = false;
  bool get isSigningIn => _isSigningIn;

  String? _authError;
  String? get authError => _authError;

  bool _isForbidden = false;
  bool get isForbidden => _isForbidden;

  List<OutboxNotification> _outbox = const [];
  List<OutboxNotification> get outbox => _outbox;

  bool get isAuthenticated => _token != null && _token!.isNotEmpty && _profile != null;

  Timer? _outboxTimer;

  Future<void> initialize() async {
    _isInitializing = true;
    notifyListeners();
    try {
      final prefs = await _repository.loadSessionPrefs();
      _serverUrl = prefs.serverUrl;
      if (prefs.token != null && prefs.token!.isNotEmpty) {
        try {
          _profile = await _repository.verifySession(
            serverUrl: _serverUrl,
            token: prefs.token!,
          );
          _token = prefs.token;
          _startOutboxPolling();
        } catch (_) {
          _token = null;
          _profile = null;
          await _repository.saveSessionPrefs(serverUrl: _serverUrl, token: null);
        }
      }
    } finally {
      _isInitializing = false;
      notifyListeners();
    }
  }

  Future<bool> signIn({
    required String serverUrl,
    required String username,
    required String password,
  }) async {
    _isSigningIn = true;
    _authError = null;
    _isForbidden = false;
    notifyListeners();

    final cleanUrl = serverUrl.trim().replaceAll(RegExp(r'/+$'), '');
    try {
      final res = await _repository.signIn(
        serverUrl: cleanUrl,
        username: username.trim(),
        password: password,
      );
      _serverUrl = cleanUrl;
      _token = res.token;
      _profile = res.profile;
      _registerCurrentDeviceSafe();
      _startOutboxPolling();
      await refreshOutbox();
      return true;
    } on RapiderApiException catch (err) {
      _isForbidden = err.statusCode == 403;
      _authError = err.message;
      return false;
    } catch (err) {
      _authError = err.toString();
      return false;
    } finally {
      _isSigningIn = false;
      notifyListeners();
    }
  }

  Future<void> signOut() async {
    _outboxTimer?.cancel();
    _outboxTimer = null;
    _token = null;
    _profile = null;
    _outbox = const [];
    await _repository.saveSessionPrefs(serverUrl: _serverUrl, token: null);
    notifyListeners();
  }

  Future<void> refreshOutbox() async {
    if (!isAuthenticated) return;
    try {
      _outbox = await _repository.getNotificationOutbox(
        serverUrl: _serverUrl,
        token: _token!,
      );
      notifyListeners();
    } catch (_) {}
  }

  void _startOutboxPolling() {
    _outboxTimer?.cancel();
    _outboxTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      refreshOutbox();
    });
  }

  void _registerCurrentDeviceSafe() {
    if (!isAuthenticated) return;
    final platform = kIsWeb
        ? 'web'
        : defaultTargetPlatform == TargetPlatform.macOS
            ? 'macos'
            : defaultTargetPlatform == TargetPlatform.iOS
                ? 'ios'
                : defaultTargetPlatform == TargetPlatform.android
                    ? 'android'
                    : 'web';
    final devTok = 'flutter-$platform-${_profile?.userId ?? 'admin'}';
    _repository
        .registerDeviceToken(
          serverUrl: _serverUrl,
          token: _token!,
          deviceToken: devTok,
          platform: platform,
          deviceName: 'Rapider Task Manager ($platform)',
        )
        .catchError((_) {});
  }

  @override
  void dispose() {
    _outboxTimer?.cancel();
    super.dispose();
  }
}
