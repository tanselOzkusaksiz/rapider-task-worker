import 'package:flutter/material.dart';

class AppTheme {
  static ThemeData light() {
    const seed = Color(0xFF2563EB);
    final scheme = ColorScheme.fromSeed(
      seedColor: seed,
      brightness: Brightness.light,
      surface: const Color(0xFFF8FAFC),
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      cardTheme: CardThemeData(
        elevation: 0,
        color: Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: const BorderSide(color: Color(0xFFE2E8F0)),
        ),
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: Colors.white,
        foregroundColor: Color(0xFF0F172A),
        elevation: 0,
        scrolledUnderElevation: 0.5,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: Colors.white,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: const BorderSide(color: Color(0xFFCBD5E1)),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: const BorderSide(color: Color(0xFFCBD5E1)),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: const BorderSide(color: seed, width: 1.5),
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      ),
    );
  }

  static ThemeData dark() {
    const seed = Color(0xFF3B82F6);
    final scheme = ColorScheme.fromSeed(
      seedColor: seed,
      brightness: Brightness.dark,
      surface: const Color(0xFF0F172A),
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: const Color(0xFF020617),
      cardTheme: CardThemeData(
        elevation: 0,
        color: const Color(0xFF0F172A),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: const BorderSide(color: Color(0xFF1E293B)),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: const Color(0xFF0F172A),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: const BorderSide(color: Color(0xFF334155)),
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      ),
    );
  }

  static ({Color bg, Color fg, Color border}) statusColors(String status) {
    switch (status.toLowerCase()) {
      case 'running':
      case 'staging':
      case 'claimed':
      case 'harvesting':
        return (
          bg: const Color(0xFFDBEAFE),
          fg: const Color(0xFF1E40AF),
          border: const Color(0xFF93C5FD),
        );
      case 'queued':
      case 'open':
        return (
          bg: const Color(0xFFEEF2FF),
          fg: const Color(0xFF3730A3),
          border: const Color(0xFFC7D2FE),
        );
      case 'draft':
      case 'on_hold':
      case 'stopped':
        return (
          bg: const Color(0xFFFEF3C7),
          fg: const Color(0xFF92400E),
          border: const Color(0xFFFCD34D),
        );
      case 'resolved':
      case 'completed':
      case 'online':
        return (
          bg: const Color(0xFFD1FAE5),
          fg: const Color(0xFF065F46),
          border: const Color(0xFF6EE7B7),
        );
      case 'pending':
      case 'draining':
      case 'idle':
        return (
          bg: const Color(0xFFFEF3C7),
          fg: const Color(0xFF92400E),
          border: const Color(0xFFFDE68A),
        );
      case 'failed':
      case 'killed':
      case 'rejected':
      case 'lost':
      case 'possibly_stuck':
        return (
          bg: const Color(0xFFFEE2E2),
          fg: const Color(0xFF991B1B),
          border: const Color(0xFFFCA5A5),
        );
      default:
        return (
          bg: const Color(0xFFF1F5F9),
          fg: const Color(0xFF334155),
          border: const Color(0xFFCBD5E1),
        );
    }
  }
}

class StatusBadge extends StatelessWidget {
  const StatusBadge({super.key, required this.status, this.label});

  final String status;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final palette = AppTheme.statusColors(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: palette.bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: palette.border),
      ),
      child: Text(
        (label ?? status).toUpperCase(),
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          color: palette.fg,
          letterSpacing: 0.4,
        ),
      ),
    );
  }
}
