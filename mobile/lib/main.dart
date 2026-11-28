import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';

void main() => runApp(const CommerceApp());

class CommerceApp extends StatelessWidget {
  const CommerceApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Prat Commerce',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff2d6041)),
      scaffoldBackgroundColor: const Color(0xfff3f4ef),
      useMaterial3: true,
    ),
    home: const StoreScreen(),
  );
}

class ApiClient {
  static const baseUrl = String.fromEnvironment(
    'API_URL',
    defaultValue: 'http://10.0.2.2:3000/api',
  );
  String? token;

  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Object? body,
    String? idempotencyKey,
  }) async {
    final client = HttpClient();
    try {
      final request = await client.openUrl(method, Uri.parse('$baseUrl/$path'));
      request.headers.set(HttpHeaders.acceptHeader, ContentType.json.mimeType);
      if (token != null) {
        request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
      }
      if (idempotencyKey != null) {
        request.headers.set('Idempotency-Key', idempotencyKey);
      }
      if (body != null) {
        request.headers.contentType = ContentType.json;
        request.write(jsonEncode(body));
      }
      final response = await request.close();
      final text = await response.transform(utf8.decoder).join();
      final payload = text.isEmpty ? null : jsonDecode(text);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ApiException(
          payload is Map
              ? payload['message']?.toString() ?? 'Request failed'
              : 'Request failed',
        );
      }
      return payload;
    } on SocketException {
      throw const ApiException('Cannot reach the store API');
    } finally {
      client.close(force: true);
    }
  }
}

class ApiException implements Exception {
  const ApiException(this.message);
  final String message;
  @override
  String toString() => message;
}

class StoreScreen extends StatefulWidget {
  const StoreScreen({super.key});
  @override
  State<StoreScreen> createState() => _StoreScreenState();
}

class _StoreScreenState extends State<StoreScreen> {
  final api = ApiClient();
  final cart = <String, int>{};
  List<dynamic> products = [];
  List<dynamic> orders = [];
  Map<String, dynamic>? user;
  bool busy = false;
  String? error;
  int tab = 0;

  @override
  void initState() {
    super.initState();
    _run(_load);
  }

  Future<void> _run(Future<void> Function() operation) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await operation();
    } catch (exception) {
      if (mounted) setState(() => error = exception.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _load() async {
    products = await api.request('products') as List<dynamic>;
    if (user != null) orders = await api.request('orders') as List<dynamic>;
    if (mounted) setState(() {});
  }

  int get cartCount => cart.values.fold(0, (sum, value) => sum + value);

  Future<void> _authenticate(
    bool register,
    String email,
    String password,
    String phone,
  ) async {
    await _run(() async {
      if (register) {
        await api.request(
          'auth/register',
          method: 'POST',
          body: {
            'email': email,
            'password': password,
            'phone': phone.trim().isEmpty ? null : phone.trim(),
          },
        );
      }
      final session = await api.request(
        'auth/login',
        method: 'POST',
        body: {'email': email, 'password': password},
      ) as Map<String, dynamic>;
      api.token = session['token'] as String;
      user = session['user'] as Map<String, dynamic>;
      await _load();
    });
  }

  Future<void> _checkout() async {
    if (user == null) {
      await _showLogin();
      return;
    }
    await _run(() async {
      await api.request(
        'orders',
        method: 'POST',
        idempotencyKey:
            '${DateTime.now().microsecondsSinceEpoch}-${user!['id']}',
        body: {
          'items': cart.entries
              .map((item) => {'productId': item.key, 'quantity': item.value})
              .toList(),
        },
      );
      cart.clear();
      tab = 1;
      await _load();
    });
  }

  Future<void> _orderAction(String id, String action) async {
    await _run(() async {
      if (action == 'invoice') {
        final invoice = await api.request('orders/$id/invoice');
        if (mounted) await _showInvoice(invoice);
      } else {
        await api.request('orders/$id/$action', method: 'POST');
        await _load();
      }
    });
  }

  Future<void> _showLogin() async {
    final email = TextEditingController();
    final password = TextEditingController();
    final phone = TextEditingController();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (context) => Padding(
        padding: EdgeInsets.fromLTRB(
          24,
          24,
          24,
          MediaQuery.viewInsetsOf(context).bottom + 24,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Your account',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 16),
            TextField(
              controller: email,
              decoration: const InputDecoration(labelText: 'Email'),
            ),
            TextField(
              controller: password,
              obscureText: true,
              decoration: const InputDecoration(
                labelText: 'Password (12+ characters)',
              ),
            ),
            TextField(
              controller: phone,
              decoration: const InputDecoration(
                labelText: 'Phone for SMS (optional)',
              ),
            ),
            const SizedBox(height: 20),
            FilledButton(
              onPressed: () {
                Navigator.pop(context);
                _authenticate(false, email.text, password.text, phone.text);
              },
              child: const Text('Sign in'),
            ),
            TextButton(
              onPressed: () {
                Navigator.pop(context);
                _authenticate(true, email.text, password.text, phone.text);
              },
              child: const Text('Create account'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _showInvoice(dynamic invoice) => showDialog<void>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text('Invoice #${invoice['number']}'),
      content: SingleChildScrollView(
        child: SelectableText(
          const JsonEncoder.withIndent(' ').convert(invoice),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Close'),
        ),
      ],
    ),
  );

  void _logout() {
    api.request('auth/session', method: 'DELETE').catchError((_) => null);
    setState(() {
      api.token = null;
      user = null;
      orders = [];
      cart.clear();
      tab = 0;
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Prat Commerce'),
      actions: [
        if (user == null)
          TextButton(
            onPressed: busy ? null : _showLogin,
            child: const Text('Sign in'),
          ),
        if (user != null)
          PopupMenuButton<String>(
            onSelected: (value) {
              if (value == 'logout') _logout();
            },
            itemBuilder: (_) => [
              PopupMenuItem(enabled: false, child: Text(user!['email'])),
              const PopupMenuItem(value: 'logout', child: Text('Sign out')),
            ],
          ),
      ],
    ),
    body: RefreshIndicator(
      onRefresh: () => _run(_load),
      child: CustomScrollView(
        slivers: [
          if (error != null)
            SliverToBoxAdapter(
              child: Container(
                color: Theme.of(context).colorScheme.errorContainer,
                padding: const EdgeInsets.all(12),
                child: Text(error!),
              ),
            ),
          if (busy) const SliverToBoxAdapter(child: LinearProgressIndicator()),
          if (tab == 0) _catalog() else _orderList(),
        ],
      ),
    ),
    bottomNavigationBar: NavigationBar(
      selectedIndex: tab,
      onDestinationSelected: (value) {
        setState(() => tab = value);
        if (value == 1 && user == null) _showLogin();
      },
      destinations: [
        NavigationDestination(
          icon: Badge(
            isLabelVisible: cartCount > 0,
            label: Text('$cartCount'),
            child: const Icon(Icons.storefront_outlined),
          ),
          selectedIcon: const Icon(Icons.storefront),
          label: 'Shop',
        ),
        const NavigationDestination(
          icon: Icon(Icons.receipt_long_outlined),
          selectedIcon: Icon(Icons.receipt_long),
          label: 'Orders',
        ),
      ],
    ),
    floatingActionButton: tab == 0 && cartCount > 0
        ? FloatingActionButton.extended(
            onPressed: busy ? null : _checkout,
            icon: const Icon(Icons.shopping_bag_outlined),
            label: Text('Checkout ($cartCount)'),
          )
        : null,
  );

  Widget _catalog() => SliverPadding(
    padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
    sliver: SliverGrid(
      gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: 420,
        mainAxisExtent: 190,
        crossAxisSpacing: 12,
        mainAxisSpacing: 12,
      ),
      delegate: SliverChildBuilderDelegate((context, index) {
        final product = products[index] as Map<String, dynamic>;
        final id = product['id'] as String;
        final quantity = cart[id] ?? 0;
        final stock = product['stock'] as int;
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  product['sku'],
                  style: Theme.of(context).textTheme.labelMedium,
                ),
                const SizedBox(height: 6),
                Text(
                  product['name'],
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const Spacer(),
                Text(
                  '${product['currency']} ${((product['price_minor'] as int) / 100).toStringAsFixed(2)}  •  $stock in stock',
                ),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    IconButton(
                      onPressed: quantity == 0
                          ? null
                          : () => setState(() {
                              if (quantity == 1) {
                                cart.remove(id);
                              } else {
                                cart[id] = quantity - 1;
                              }
                            }),
                      icon: const Icon(Icons.remove_circle_outline),
                    ),
                    Text('$quantity'),
                    IconButton(
                      onPressed: quantity >= stock
                          ? null
                          : () => setState(() => cart[id] = quantity + 1),
                      icon: const Icon(Icons.add_circle_outline),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      }, childCount: products.length),
    ),
  );

  Widget _orderList() {
    if (user == null) {
      return const SliverFillRemaining(
        child: Center(child: Text('Sign in to view your orders')),
      );
    }
    if (orders.isEmpty) {
      return const SliverFillRemaining(
        child: Center(child: Text('No orders yet')),
      );
    }
    return SliverPadding(
      padding: const EdgeInsets.all(16),
      sliver: SliverList.separated(
        itemCount: orders.length,
        separatorBuilder: (_, _) => const SizedBox(height: 8),
        itemBuilder: (context, index) {
          final order = orders[index] as Map<String, dynamic>;
          final status = order['status'] as String;
          final items = order['items'] as List<dynamic>;
          return Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${order['currency']} ${((order['total_minor'] as int) / 100).toStringAsFixed(2)}',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                  Text(status.toUpperCase()),
                  const Divider(),
                  ...items.map(
                    (item) => Text('${item['name']} × ${item['quantity']}'),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    children: [
                      if (status == 'pending')
                        FilledButton(
                          onPressed: busy
                              ? null
                              : () => _orderAction(order['id'], 'pay'),
                          child: const Text('Pay'),
                        ),
                      if (status == 'pending')
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => _orderAction(order['id'], 'cancel'),
                          child: const Text('Cancel'),
                        ),
                      if (status == 'paid' || status == 'fulfilled')
                        OutlinedButton(
                          onPressed: busy
                              ? null
                              : () => _orderAction(order['id'], 'invoice'),
                          child: const Text('Invoice'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}
