import { Component } from '@angular/core';
import { DatePipe, UpperCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { bootstrapApplication } from '@angular/platform-browser';

type View = 'home' | 'shop' | 'orders' | 'admin';

interface StoreInfo { id: string; code: string; name: string; default_currency: string; default_locale: string }
interface Theme { tokens: Record<string, string | number>; assets: Record<string, { uri: string }> }
interface Category { id: string; name: string; slug: string; description?: string }
interface Product {
  id: string; name: string; slug: string; shortDescription: string; category: string; categorySlug: string;
  defaultVariantId: string; sku: string; variantTitle: string; priceMinor: string; compareAtMinor?: string;
  currency: string; available: number; imageUri?: string;
}
interface ProductDetail extends Product {
  description?: string; variants: Array<{ id: string; sku: string; title: string; priceMinor: string; compareAtMinor?: string; currency: string; available: number; isDefault: boolean }>;
  media: Array<{ uri: string; altText?: string }>;
}
interface CartItem { id: string; variantId: string; productName: string; variantName: string; sku: string; quantity: number; unitPriceMinor: string; lineTotalMinor: number }
interface Cart { id: string; status: string; items: CartItem[]; subtotal_minor: string }
interface ShippingMethod { id: string; name: string; serviceLevel: string; priceMinor: string; minDeliveryDays: number; maxDeliveryDays: number }
interface Actor { id: string; email: string; phone?: string; fullName?: string; role: string }
interface OrderSummary { id: string; orderNumber: string; currency: string; totalMinor: string; paymentStatus: string; fulfillmentStatus: string; orderStatus: string; placedAt: string }

@Component({
  selector: 'prat-store',
  imports: [FormsModule, DatePipe, UpperCasePipe],
  templateUrl: './store.html',
})
class Storefront {
  readonly Number = Number;
  view: View = 'home';
  store?: StoreInfo;
  products: Product[] = [];
  categories: Category[] = [];
  content: Record<string, string> = {};
  selectedProduct?: ProductDetail;
  selectedCategory = '';
  search = '';
  cart?: Cart;
  shippingMethods: ShippingMethod[] = [];
  selectedShipping = '';
  cartOpen = false;
  checkoutOpen = false;
  loginOpen = false;
  mobileNavOpen = false;
  checkoutComplete?: { orderNumber: string };
  actor?: Actor;
  orders: OrderSummary[] = [];
  dashboard?: Record<string, unknown>;
  inventory: Array<Record<string, unknown>> = [];
  adminOrders: Array<Record<string, unknown>> = [];
  token = localStorage.getItem('stride.session') ?? '';
  busy = false;
  error = '';
  notice = '';

  authMode: 'login' | 'register' = 'login';
  auth = { fullName: '', email: '', phone: '', password: '' };
  checkout = { recipientName: '', email: '', phone: '', line1: '', line2: '', city: '', state: '', postalCode: '', countryCode: 'IN', method: 'upi' };

  constructor() {
    void this.initialize();
  }

  get filteredProducts() {
    const query = this.search.trim().toLowerCase();
    return this.products.filter(product =>
      (!this.selectedCategory || product.categorySlug === this.selectedCategory) &&
      (!query || `${product.name} ${product.shortDescription} ${product.category}`.toLowerCase().includes(query)),
    );
  }

  get cartCount() { return this.cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0; }
  get activeShipping() { return this.shippingMethods.find(method => method.id === this.selectedShipping); }
  get isStaff() { return Boolean(this.actor && this.actor.role !== 'customer'); }

  async initialize() {
    await this.perform(async () => {
      const [store, theme, categories, catalogue, entries] = await Promise.all([
        this.request<StoreInfo>('store'), this.request<Theme>('store/theme'), this.request<Category[]>('categories'),
        this.request<{ items: Product[] }>('products'), this.request<Array<{ key: string; value: string }>>('content?prefix=home.'),
      ]);
      this.store = store;
      this.categories = categories;
      this.products = catalogue.items;
      this.content = Object.fromEntries(entries.map(entry => [entry.key, entry.value]));
      this.applyTheme(theme.tokens);
      if (this.token) {
        try {
          this.actor = await this.request<Actor>('account');
          await this.loadOrders();
        } catch {
          this.token = '';
          localStorage.removeItem('stride.session');
        }
      }
      const cartId = localStorage.getItem('stride.cart');
      if (cartId) {
        try { this.cart = await this.request<Cart>(`carts/${cartId}`); }
        catch { localStorage.removeItem('stride.cart'); }
      }
    });
  }

  private async request<T>(path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const response = await fetch(`/api/v1/${path}`, {
      method,
      headers: {
        'X-Store-Code': 'stride',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message ?? 'Something went wrong. Please try again.');
    return payload as T;
  }

  async perform(operation: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.notice = '';
    try { await operation(); }
    catch (error) { this.error = error instanceof Error ? error.message : 'Something went wrong.'; }
    finally { this.busy = false; }
  }

  private applyTheme(tokens: Record<string, string | number>) {
    const root = document.documentElement.style;
    const mappings: Record<string, string> = {
      'color.background': '--background', 'color.surface': '--surface', 'color.text': '--ink', 'color.muted': '--muted',
      'color.primary': '--acid', 'color.hero': '--forest', 'color.border': '--line', 'color.soft': '--soft',
      'type.display.family': '--display', 'type.body.family': '--body', 'card.radius': '--radius',
    };
    for (const [token, variable] of Object.entries(mappings)) {
      const value = tokens[token];
      if (value !== undefined) root.setProperty(variable, typeof value === 'number' && token === 'card.radius' ? `${value}px` : String(value));
    }
  }

  money(value: string | number | undefined, currency = 'INR') {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(value ?? 0) / 100);
  }

  go(view: View, category = '') {
    this.view = view;
    this.selectedCategory = category;
    this.selectedProduct = undefined;
    this.mobileNavOpen = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (view === 'orders') void this.perform(() => this.loadOrders());
    if (view === 'admin') void this.perform(() => this.loadAdmin());
  }

  shopCategory(slug: string) { this.go('shop', slug); }

  openProduct(product: Product) {
    void this.perform(async () => {
      const detail = await this.request<ProductDetail>(`products/${product.slug}`);
      this.selectedProduct = { ...product, ...detail };
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  closeProduct() { this.selectedProduct = undefined; }

  async ensureCart() {
    if (this.cart?.status === 'active') return;
    const anonymousId = localStorage.getItem('stride.browser') ?? crypto.randomUUID();
    localStorage.setItem('stride.browser', anonymousId);
    this.cart = await this.request<Cart>('carts', 'POST', this.actor ? {} : { anonymousId });
    localStorage.setItem('stride.cart', this.cart.id);
  }

  addToCart(product: Product | ProductDetail, variantId?: string) {
    return this.perform(async () => {
      await this.ensureCart();
      this.cart = await this.request<Cart>(`carts/${this.cart!.id}/items`, 'POST', { variantId: variantId ?? product.defaultVariantId, quantity: 1 });
      this.cartOpen = true;
      this.selectedProduct = undefined;
      this.notice = `${product.name} added to your bag.`;
    });
  }

  updateCart(item: CartItem, quantity: number) {
    return this.perform(async () => {
      if (!this.cart) return;
      if (quantity <= 0) this.cart = await this.request<Cart>(`carts/${this.cart.id}/items/${item.id}`, 'DELETE');
      else this.cart = await this.request<Cart>(`carts/${this.cart.id}/items/${item.id}`, 'PATCH', { quantity });
    });
  }

  beginCheckout() {
    return this.perform(async () => {
      if (!this.cart?.items.length) throw new Error('Your bag is empty.');
      this.shippingMethods = await this.request<ShippingMethod[]>(`carts/${this.cart.id}/shipping-options`);
      this.selectedShipping = this.shippingMethods[0]?.id ?? '';
      this.checkout.recipientName = this.actor?.fullName ?? this.checkout.recipientName;
      this.checkout.email = this.actor?.email ?? this.checkout.email;
      this.checkout.phone = this.actor?.phone ?? this.checkout.phone;
      this.cartOpen = false;
      this.checkoutOpen = true;
    });
  }

  placeOrder() {
    return this.perform(async () => {
      if (!this.cart || !this.selectedShipping) throw new Error('Choose a delivery option.');
      const key = `web-${this.cart.id}`;
      const order = await this.request<Record<string, unknown>>('orders', 'POST', {
        cartId: this.cart.id,
        shippingMethodId: this.selectedShipping,
        customer: { email: this.checkout.email, phone: this.checkout.phone },
        shippingAddress: {
          recipientName: this.checkout.recipientName, phone: this.checkout.phone, line1: this.checkout.line1,
          line2: this.checkout.line2 || undefined, city: this.checkout.city, state: this.checkout.state,
          postalCode: this.checkout.postalCode, countryCode: this.checkout.countryCode,
        },
      }, { 'Idempotency-Key': key });
      const guestToken = String(order['orderAccessToken'] ?? '');
      const paid = await this.request<Record<string, unknown>>(`orders/${order['id']}/payments`, 'POST', { method: this.checkout.method }, guestToken ? { 'X-Order-Token': guestToken } : {});
      this.checkoutComplete = { orderNumber: String(paid['order_number']) };
      this.checkoutOpen = false;
      this.cart = undefined;
      localStorage.removeItem('stride.cart');
      if (this.actor) await this.loadOrders();
    });
  }

  authenticate() {
    return this.perform(async () => {
      if (this.authMode === 'register') {
        await this.request('auth/register', 'POST', this.auth);
      }
      const session = await this.request<{ token: string; user: Actor }>('auth/login', 'POST', { email: this.auth.email, password: this.auth.password });
      this.token = session.token;
      this.actor = session.user;
      localStorage.setItem('stride.session', this.token);
      this.loginOpen = false;
      this.auth.password = '';
      await this.loadOrders();
    });
  }

  logout() {
    return this.perform(async () => {
      await this.request('auth/session', 'DELETE');
      this.token = '';
      this.actor = undefined;
      this.orders = [];
      localStorage.removeItem('stride.session');
      this.go('home');
    });
  }

  async loadOrders() {
    if (!this.actor) return;
    this.orders = await this.request<OrderSummary[]>('orders');
  }

  async loadAdmin() {
    if (!this.isStaff) return;
    const [dashboard, inventory, orders] = await Promise.all([
      this.request<Record<string, unknown>>('admin/dashboard'),
      this.request<Array<Record<string, unknown>>>('admin/inventory'),
      this.request<Array<Record<string, unknown>>>('admin/orders'),
    ]);
    this.dashboard = dashboard;
    this.inventory = inventory;
    this.adminOrders = orders;
  }

  metric(key: string): string | number {
    const metrics = this.dashboard?.['metrics'] as Record<string, unknown> | undefined;
    const value = metrics?.[key];
    return typeof value === 'string' || typeof value === 'number' ? value : 0;
  }
}

void bootstrapApplication(Storefront);
