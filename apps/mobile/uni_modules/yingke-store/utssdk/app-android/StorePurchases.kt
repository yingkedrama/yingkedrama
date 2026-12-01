package uts.sdk.modules.yingkeStore

import android.app.Activity
import android.os.Handler
import android.os.Looper
import com.android.billingclient.api.*
import org.json.JSONArray
import org.json.JSONObject

// A connection belongs to one operation. Receipts remain in Play until the server acknowledges them.
object StorePurchases {
    @JvmStatic fun call(activity: Activity, request: String, callback: (String) -> Unit) {
        activity.runOnUiThread { try { Operation(activity, JSONObject(request), callback).start() }
            catch (_: Exception) { callback("{\"error\":\"STORE_UNAVAILABLE\"}") } }
    }
    private class Operation(val activity:Activity,val input:JSONObject,val callback:(String)->Unit):PurchasesUpdatedListener {
        val handler=Handler(Looper.getMainLooper())
        var completed=false
        val timeout=Runnable { fail("STORE_TIMEOUT") }
        val client=BillingClient.newBuilder(activity.applicationContext).setListener(this)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()).build()
        fun done(value:JSONObject) { if(completed)return; completed=true;handler.removeCallbacks(timeout);client.endConnection();callback(value.toString()) }
        fun fail(code:String)=done(JSONObject().put("error",code))
        fun start(){
            handler.postDelayed(timeout,120000)
            client.startConnection(object:BillingClientStateListener {
                override fun onBillingServiceDisconnected(){ fail("STORE_DISCONNECTED") }
                override fun onBillingSetupFinished(result:BillingResult){
                    if(result.responseCode!=BillingClient.BillingResponseCode.OK){fail("STORE_UNAVAILABLE");return}
                    when(input.optString("op")){
                        "products","purchase"->products()
                        "restore","pending"->owned()
                        "finish"->done(JSONObject().put("ok",true)) // Server acknowledges; never consume lifetime products.
                        else->fail("STORE_REQUEST_INVALID")
                    }
                }
            })
        }
        fun products(){
            val ids=if(input.optString("op")=="purchase") listOf(input.getString("sku")) else {
                val array=input.optJSONArray("skus")?:JSONArray();(0 until array.length()).map{array.getString(it)}
            }
            if(ids.isEmpty()||ids.size>100){done(JSONObject().put("products",JSONArray()));return}
            val params=QueryProductDetailsParams.newBuilder().setProductList(ids.distinct().map{
                QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(BillingClient.ProductType.INAPP).build()
            }).build()
            client.queryProductDetailsAsync(params){ result, response ->
                if(completed)return@queryProductDetailsAsync
                if(result.responseCode!=BillingClient.BillingResponseCode.OK){fail("STORE_PRODUCTS_UNAVAILABLE");return@queryProductDetailsAsync}
                if(input.optString("op")=="purchase"){
                    val product=response.productDetailsList.firstOrNull{it.productId==input.optString("sku")}
                    val offer=product?.let{offer(it)}
                    if(product==null||offer==null){fail("STORE_PRODUCTS_UNAVAILABLE");return@queryProductDetailsAsync}
                    val account=input.optString("accountToken")
                    if(!Regex("^[a-f0-9]{64}$").matches(account)){fail("STORE_ACCOUNT_REQUIRED");return@queryProductDetailsAsync}
                    val builder=BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(product)
                    offer.offerToken?.let{builder.setOfferToken(it)}
                    val p=builder.build()
                    val flow=BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(p)).setObfuscatedAccountId(account).setObfuscatedProfileId(input.getString("intentId")).build()
                    val launch=client.launchBillingFlow(activity,flow)
                    if(launch.responseCode!=BillingClient.BillingResponseCode.OK)fail(if(launch.responseCode==BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED)"STORE_ALREADY_OWNED" else "STORE_UNAVAILABLE")
                }else{
                    val out=JSONArray()
                    for(p in response.productDetailsList){val offer=offer(p)?:continue;out.put(JSONObject().put("sku",p.productId).put("title",p.name).put("displayPrice",offer.formattedPrice))}
                    done(JSONObject().put("products",out))
                }
            }
        }
        fun offer(p:ProductDetails):ProductDetails.OneTimePurchaseOfferDetails? =
            p.oneTimePurchaseOfferDetailsList?.filter{it.rentalDetails==null&&it.preorderDetails==null&&it.offerId==null&&it.priceAmountMicros>0}?.singleOrNull()
        fun owned(){client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build()){result,list ->
            if(result.responseCode!=BillingClient.BillingResponseCode.OK){fail("STORE_RESTORE_FAILED");return@queryPurchasesAsync}
            val own=list.filter{it.purchaseState==Purchase.PurchaseState.PURCHASED&&it.quantity==1&&it.products.size==1&&it.accountIdentifiers?.obfuscatedAccountId==input.optString("accountToken")}.sortedBy{it.orderId}
            val cursor=input.optInt("cursor",0).coerceAtLeast(0)
            val start=if(cursor<own.size)cursor else 0
            val end=(start+20).coerceAtMost(own.size)
            val out=JSONArray();for(p in own.subList(start,end))out.put(receipt(p))
            done(JSONObject().put("purchases",out).put("nextCursor",if(end<own.size)end else 0))
        }}
        fun receipt(p:Purchase)=JSONObject().put("reference",p.purchaseToken).put("sku",p.products.single()).put("accountToken",p.accountIdentifiers?.obfuscatedAccountId?:"")
        override fun onPurchasesUpdated(result:BillingResult,purchases:MutableList<Purchase>?){
            if(completed)return
            if(result.responseCode==BillingClient.BillingResponseCode.USER_CANCELED){fail("STORE_CANCELLED");return}
            if(result.responseCode!=BillingClient.BillingResponseCode.OK){fail("STORE_PURCHASE_FAILED");return}
            val p=purchases?.singleOrNull()
            if(p==null||p.quantity!=1||p.products.size!=1||p.products.single()!=input.optString("sku")){fail("STORE_PURCHASE_INVALID");return}
            if(p.purchaseState==Purchase.PurchaseState.PENDING){fail("STORE_PENDING");return}
            if(p.purchaseState!=Purchase.PurchaseState.PURCHASED){fail("STORE_PURCHASE_FAILED");return}
            done(JSONObject().put("purchase",receipt(p)))
        }
    }
}
