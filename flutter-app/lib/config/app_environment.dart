import 'package:flutter/foundation.dart';
import 'platform_env_stub.dart'
    if (dart.library.io) 'platform_env_io.dart' as platform_env;

class AppEnvironment {
  static const String defaultRapiderServerUrl = 'https://dev.api.rappider.com';

  static const String _defineServerUrl =
      String.fromEnvironment('RAPIDER_SERVER_URL');
  static const String _defineApiUrl = String.fromEnvironment('RAPIDER_API_URL');

  static String normalizeServerUrl(String raw) =>
      raw.trim().replaceAll(RegExp(r'/+$'), '');

  static String get envServerUrl {
    if (_defineServerUrl.trim().isNotEmpty) {
      return normalizeServerUrl(_defineServerUrl);
    }
    if (_defineApiUrl.trim().isNotEmpty) {
      return normalizeServerUrl(_defineApiUrl);
    }

    final runtimeEnv = platform_env.readPlatformEnvironment('RAPIDER_SERVER_URL') ??
        platform_env.readPlatformEnvironment('RAPIDER_API_URL') ??
        platform_env.readPlatformEnvironment('RAPIDER_BACKEND_URL');
    if (runtimeEnv != null && runtimeEnv.trim().isNotEmpty) {
      return normalizeServerUrl(runtimeEnv);
    }

    if (kIsWeb) {
      final origin = Uri.base.origin;
      if (origin.isNotEmpty && origin != 'null' && !origin.startsWith('file:')) {
        return '${normalizeServerUrl(origin)}/api';
      }
    }

    return defaultRapiderServerUrl;
  }
}
