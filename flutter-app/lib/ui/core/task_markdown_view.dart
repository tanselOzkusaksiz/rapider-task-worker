import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';

String sanitizeTaskMarkdown(String raw) {
  return raw
      .replaceAll(
        RegExp(r'^\s*</?untrusted_[a-zA-Z0-9_]+>\s*$', multiLine: true),
        '',
      )
      .trim();
}

class TaskMarkdownView extends StatelessWidget {
  const TaskMarkdownView({
    super.key,
    required this.data,
    this.fontSize = 13,
  });

  final String data;
  final double fontSize;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final baseStyle = theme.textTheme.bodyMedium?.copyWith(
          fontSize: fontSize,
          height: 1.45,
        ) ??
        TextStyle(fontSize: fontSize, height: 1.45);
    final isDark = theme.brightness == Brightness.dark;

    return SelectionArea(
      child: MarkdownBody(
        data: sanitizeTaskMarkdown(data),
        selectable: false,
        extensionSet: md.ExtensionSet.gitHubFlavored,
        onTapLink: (text, href, title) {
          if (href != null && href.isNotEmpty) {
            final uri = Uri.tryParse(href);
            if (uri != null) {
              launchUrl(uri);
            }
          }
        },
        styleSheet: MarkdownStyleSheet.fromTheme(theme).copyWith(
          p: baseStyle,
          listBullet: baseStyle,
          h1: baseStyle.copyWith(fontSize: fontSize + 6, fontWeight: FontWeight.w700),
          h2: baseStyle.copyWith(fontSize: fontSize + 4, fontWeight: FontWeight.w700),
          h3: baseStyle.copyWith(fontSize: fontSize + 2, fontWeight: FontWeight.w700),
          code: TextStyle(
            fontFamily: 'monospace',
            fontSize: fontSize - 1,
            backgroundColor: isDark
                ? const Color(0xFF1E293B)
                : const Color(0xFFF1F5F9),
          ),
          codeblockDecoration: BoxDecoration(
            color: isDark ? const Color(0xFF0F172A) : const Color(0xFFF8FAFC),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
            ),
          ),
          blockquoteDecoration: BoxDecoration(
            border: Border(
              left: BorderSide(
                color: theme.colorScheme.primary.withValues(alpha: 0.45),
                width: 3,
              ),
            ),
          ),
          blockquotePadding: const EdgeInsets.only(left: 12, top: 4, bottom: 4),
          tableBorder: TableBorder.all(
            color: isDark ? const Color(0xFF334155) : const Color(0xFFE2E8F0),
            width: 1,
          ),
          tableCellsPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        ),
      ),
    );
  }
}
