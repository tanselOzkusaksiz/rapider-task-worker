import 'dart:io';
import 'dart:typed_data';
import 'dart:ui';
import 'package:file_picker/file_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

Future<String?> saveOrShareArtifactPlatform({
  required String fileName,
  required String mimeType,
  required Uint8List bytes,
  Rect? shareOrigin,
}) async {
  final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
  if (Platform.isMacOS || Platform.isLinux || Platform.isWindows) {
    final savePath = await FilePicker.platform.saveFile(
      dialogTitle: 'Save Artifact',
      fileName: safeName,
      bytes: bytes,
    );
    if (savePath == null || savePath.isEmpty) {
      return null;
    }
    await File(savePath).writeAsBytes(bytes, flush: true);
    return 'Saved $safeName';
  }

  final dir = await getTemporaryDirectory();
  final file = File('${dir.path}/$safeName');
  await file.writeAsBytes(bytes, flush: true);
  final origin = (shareOrigin != null && shareOrigin.width > 0 && shareOrigin.height > 0)
      ? shareOrigin
      : const Rect.fromLTWH(100, 100, 200, 48);
  await SharePlus.instance.share(
    ShareParams(
      files: [XFile(file.path, mimeType: mimeType, name: safeName)],
      title: safeName,
      sharePositionOrigin: origin,
    ),
  );
  return 'Ready to save or share $safeName';
}
