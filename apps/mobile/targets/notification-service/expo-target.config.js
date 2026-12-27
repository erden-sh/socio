// The iOS notification service extension (modules/socio-push/README.md, Extension), through
// @bacons/apple-targets, which app.config.ts lists for every build but a Personal Team one. It decrypts
// each push the relay sends with `mutable-content` and shows the server's title and body
// (NotificationService.swift, over Shared/: a link to each of socio-push's ios/Shared files, which the
// app's module compiles too; Xcode's synchronized folder doesn't follow a linked folder).
//
// Its ids come from the variant's bundle id, so each variant's extension pairs with its own app:
// `<bundle id>.NotificationService`, the app group `group.<bundle id>` and the keychain group
// `$(AppIdentifierPrefix)<bundle id>.shared`, both of which plugins/push.ts gives the app
// (`appGroup`, `keychainGroups`; tests/native-config.test.ts holds them equal). The extension has the
// shared keychain group alone, so its default group, which PushKeychain.defaultAccessGroup finds, is it.

/** @param {import('expo/config').ExpoConfig} config */
module.exports = (config) => {
    const id = config.ios?.bundleIdentifier;
    if (!id) {
        throw new Error('targets/notification-service needs ios.bundleIdentifier.');
    }
    return {
        type: 'notification-service',
        name: 'NotificationService',
        bundleIdentifier: '.NotificationService',
        // The app's (expo-build-properties in app.config.ts).
        deploymentTarget: '17.4',
        entitlements: {
            'com.apple.security.application-groups': [`group.${id}`],
            'keychain-access-groups': [`$(AppIdentifierPrefix)${id}.shared`],
        },
    };
};
