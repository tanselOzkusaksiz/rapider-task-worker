import 'dart:typed_data';
import 'dart:ui';
import 'artifact_downloader_stub.dart'
    if (dart.library.js_interop) 'artifact_downloader_web.dart'
    if (dart.library.io) 'artifact_downloader_io.dart' as impl;

Future<String?> saveOrShareArtifact({
  required String fileName,
  required String mimeType,
  required Uint8List bytes,
  Rect? shareOrigin,
}) {
  return impl.saveOrShareArtifactPlatform(
    fileName: fileName,
    mimeType: mimeType,
    bytes: bytes,
    shareOrigin: shareOrigin,
  );
}
