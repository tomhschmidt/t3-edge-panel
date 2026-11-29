import CryptoKit
import Foundation
import Security

// T3PanelSessions keeps T3 Panel's saved T3 sessions in the login Keychain. The panel runs it once per
// request, writes one JSON request to its stdin, {"action": "get" | "set" | "delete", "key": …, "value"?: …},
// and reads one JSON reply from its stdout, {"value": … | null, "error"?: …}.
//
// It is a separate program so that the code macOS asks about stays the same across panel rebuilds. For an
// app without an Apple team, macOS ties a Keychain "Always Allow" to the exact code that asked, and the
// panel's code changes with every rebuild. native/build.sh reuses this program's compiled code until this
// file changes, so its access lasts until then.

func reply(_ fields: [String: Any]) -> Never {
    var fields = fields
    if fields["value"] == nil { fields["value"] = NSNull() }
    let data = (try? JSONSerialization.data(withJSONObject: fields)) ?? Data(#"{"value":null,"error":"Unable to reply."}"#.utf8)
    FileHandle.standardOutput.write(data)
    exit(fields["error"] == nil ? 0 : 1)
}

func failure(_ status: OSStatus) -> String {
    SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)"
}

// Only T3 Panel signed with this program's certificate may use it: the panel that runs it from its bundle.
func calledByPanel() -> Bool {
    var me: SecCode?, ownCode: SecStaticCode?, info: CFDictionary?, parent: SecCode?, panel: SecRequirement?
    guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
          SecCodeCopyStaticCode(me, [], &ownCode) == errSecSuccess, let ownCode,
          SecCodeCopySigningInformation(ownCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
    else { return false }
    var requirement = #"identifier "local.t3panel.app""#
    // Ad hoc builds have no certificate to compare.
    if let certificates = (info as? [String: Any])?[kSecCodeInfoCertificates as String] as? [SecCertificate],
       let leaf = certificates.first {
        let digest = Insecure.SHA1.hash(data: SecCertificateCopyData(leaf) as Data)
        requirement += #" and certificate leaf = H""# + digest.map { String(format: "%02x", $0) }.joined() + #"""#
    }
    guard SecRequirementCreateWithString(requirement as CFString, [], &panel) == errSecSuccess, let panel,
          SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String: getppid()] as CFDictionary, [], &parent) == errSecSuccess,
          let parent
    else { return false }
    return SecCodeCheckValidity(parent, [], panel) == errSecSuccess
}

// Reading the request first means the panel's write never meets a closed pipe.
let input = FileHandle.standardInput.readDataToEndOfFile()
guard calledByPanel() else { reply(["error": "Only T3 Panel can use its saved sessions."]) }
guard let request = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any],
      let action = request["action"] as? String,
      let key = request["key"] as? String, !key.isEmpty && key.utf8.count <= 1024
else { reply(["error": "Unsupported credential request."]) }
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "local.t3panel.app.sessions",
    kSecAttrAccount as String: key
]
switch action {
case "get":
    var attributes = query
    attributes[kSecMatchLimit as String] = kSecMatchLimitOne
    attributes[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(attributes as CFDictionary, &value)
    if status == errSecItemNotFound { reply([:]) }
    guard status == errSecSuccess else { reply(["error": failure(status)]) }
    guard let data = value as? Data, let text = String(data: data, encoding: .utf8) else { reply([:]) }
    reply(["value": text])
case "set":
    guard let value = request["value"] as? String else { reply(["error": "Missing credential."]) }
    let data = Data(value.utf8)
    var status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        status = SecItemAdd(item as CFDictionary, nil)
    }
    reply(status == errSecSuccess ? [:] : ["error": failure(status)])
case "delete":
    let status = SecItemDelete(query as CFDictionary)
    reply(status == errSecSuccess || status == errSecItemNotFound ? [:] : ["error": failure(status)])
default:
    reply(["error": "Unsupported credential operation."])
}
