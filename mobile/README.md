# Prat Commerce mobile

Flutter customer application for Android and iOS. It supports account creation,
sign-in, browsing inventory, cart management, checkout, payments, order history,
cancellation, and invoice viewing.

The Android emulator connects to `http://10.0.2.2:3000/api` by default. Supply a
different endpoint for iOS or physical devices:

```sh
flutter run --dart-define=API_URL=http://127.0.0.1:3000/api
```
