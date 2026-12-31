import CryptoKit
import Foundation
import LocalAuthentication
import Security

struct Binding: Codable {
    let deviceKey: Data
    let peer: Data
    let sealed: Data
}

struct Request: Decodable {
    let note: String
    let password: String?
    let binding: Binding?
}

enum Failure: Error { case unavailable, invalidRequest }

func process(_ request: Request) throws -> Data {
    let context = LAContext()
    context.localizedReason = request.binding == nil
        ? "Enable Touch ID for this encrypted note in Obsidian"
        : "Unlock an encrypted note in Obsidian"
    context.localizedFallbackTitle = ""
    guard SecureEnclave.isAvailable,
          context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
          context.biometryType == .touchID else { throw Failure.unavailable }

    let key: SecureEnclave.P256.KeyAgreement.PrivateKey
    let peer: P256.KeyAgreement.PublicKey
    if let binding = request.binding {
        key = try .init(dataRepresentation: binding.deviceKey, authenticationContext: context)
        peer = try .init(x963Representation: binding.peer)
    } else {
        guard let access = SecAccessControlCreateWithFlags(nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], nil)
            else { throw Failure.unavailable }
        key = try .init(accessControl: access, authenticationContext: context)
        // Keep only the public half. Deriving the same secret again requires the device key.
        peer = P256.KeyAgreement.PrivateKey().publicKey
    }

    let secret = try key.sharedSecretFromKeyAgreement(with: peer)
    let wrappingKey = secret.hkdfDerivedSymmetricKey(using: SHA256.self,
        salt: Data("meld-encrypt-touch-id-v1".utf8), sharedInfo: Data(request.note.utf8),
        outputByteCount: 32)
    if let binding = request.binding {
        let password = try AES.GCM.open(AES.GCM.SealedBox(combined: binding.sealed), using: wrappingKey)
        return try JSONEncoder().encode(String(decoding: password, as: UTF8.self))
    }
    guard let password = request.password, !password.isEmpty,
          let sealed = try AES.GCM.seal(Data(password.utf8), using: wrappingKey).combined
        else { throw Failure.invalidRequest }
    return try JSONEncoder().encode(Binding(deviceKey: key.dataRepresentation,
        peer: peer.x963Representation, sealed: sealed))
}

do {
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    FileHandle.standardOutput.write(try process(request))
} catch {
    // Never include request data or credentials in diagnostics.
    exit(1)
}
