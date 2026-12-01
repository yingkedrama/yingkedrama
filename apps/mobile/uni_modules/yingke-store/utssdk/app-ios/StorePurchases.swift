import Foundation
import StoreKit

@objc public class StorePurchases: NSObject {
    @objc public static func call(_ request: String, _ callback: @escaping (String) -> Void) {
        Task { @MainActor in
            func respond(_ value: [String: Any]) {
                guard let bytes = try? JSONSerialization.data(withJSONObject: value), let text = String(data: bytes, encoding: .utf8) else { callback("{\"error\":\"STORE_UNAVAILABLE\"}"); return }
                callback(text)
            }
            func receipt(_ t: StoreKit.Transaction) -> [String: String] {
                ["reference": String(t.id), "sku": t.productID, "accountToken": t.appAccountToken?.uuidString.lowercased() ?? ""]
            }
            guard let bytes = request.data(using: .utf8), let input = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any], let op = input["op"] as? String else { respond(["error":"STORE_REQUEST_INVALID"]); return }
            do {
                switch op {
                case "products":
                    let ids = input["skus"] as? [String] ?? []
                    guard ids.count <= 100 else { respond(["error":"STORE_REQUEST_INVALID"]); return }
                    let products = try await Product.products(for: ids).filter { $0.type == .nonConsumable }
                    respond(["products": products.map { ["sku":$0.id,"title":$0.displayName,"displayPrice":$0.displayPrice] }])
                case "purchase":
                    guard let sku = input["sku"] as? String, let token = input["accountToken"] as? String, let account = UUID(uuidString: token), let product = try await Product.products(for: [sku]).first, product.type == .nonConsumable else { respond(["error":"STORE_PRODUCTS_UNAVAILABLE"]); return }
                    switch try await product.purchase(options: [.appAccountToken(account)]) {
                    case .success(let result):
                        guard case .verified(let transaction) = result, transaction.productID == sku, transaction.appAccountToken == account else { respond(["error":"STORE_PURCHASE_INVALID"]); return }
                        // Finishing here would lose recovery if the server failed to commit.
                        respond(["purchase":receipt(transaction)])
                    case .pending: respond(["error":"STORE_PENDING"])
                    case .userCancelled: respond(["error":"STORE_CANCELLED"])
                    @unknown default: respond(["error":"STORE_PURCHASE_FAILED"])
                    }
                case "pending", "restore":
                    if op == "restore" { try await AppStore.sync() }
                    var transactions: [UInt64: StoreKit.Transaction] = [:]
                    for await result in StoreKit.Transaction.unfinished {
                        if case .verified(let t) = result, t.productType == .nonConsumable { transactions[t.id] = t }
                        if transactions.count >= 10000 { break }
                    }
                    for await result in StoreKit.Transaction.currentEntitlements {
                        if case .verified(let t) = result, t.productType == .nonConsumable, t.revocationDate == nil { transactions[t.id] = t }
                        if transactions.count >= 10000 { break }
                    }
                    let account = (input["accountToken"] as? String ?? "").lowercased()
                    let own = transactions.values.filter { $0.appAccountToken?.uuidString.lowercased() == account }.sorted { $0.id < $1.id }
                    let cursor = max(0, input["cursor"] as? Int ?? 0)
                    let start = cursor < own.count ? cursor : 0
                    let end = min(start + 20, own.count)
                    respond(["purchases": own[start..<end].map { receipt($0) }, "nextCursor": end < own.count ? end : 0])
                case "finish":
                    guard let reference = input["reference"] as? String else { respond(["error":"STORE_REQUEST_INVALID"]); return }
                    for await result in StoreKit.Transaction.unfinished {
                        if case .verified(let t) = result, String(t.id) == reference { await t.finish(); break }
                    }
                    respond(["ok":true])
                default: respond(["error":"STORE_REQUEST_INVALID"])
                }
            } catch { respond(["error":"STORE_UNAVAILABLE"]) }
        }
    }
}
