import 'package:flutter_test/flutter_test.dart';
import 'package:prat_commerce/main.dart';

void main() {
  testWidgets('renders store navigation', (tester) async {
    await tester.pumpWidget(const CommerceApp());
    expect(find.text('Prat Commerce'), findsOneWidget);
    expect(find.text('Shop'), findsOneWidget);
    expect(find.text('Orders'), findsOneWidget);
  });
}
