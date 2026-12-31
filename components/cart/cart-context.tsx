"use client";
import { cartAnalyticsItem } from '@/lib/analytics/cart-measurement';
import { trackShopifyAddToCart, prepareShopifyCartMeasurement } from '@/lib/analytics/shopify-visits';

import { assertStockQuantity } from "@/lib/shopify/inventory-limit";
import { trackProduct } from "@/lib/analytics/ga4";
import type {
  Cart,
  CartItem,
  Product,
  ProductVariant,
} from "@/lib/shopify/types";
import type React from "react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useOptimistic,
  startTransition,
} from "react";
import { watchReturnRefresh } from "@/lib/browser/return-refresh";
import { useRouter, usePathname } from "next/navigation";
import { UAE_DIRHAM_CODE } from "@/lib/constants";

type UpdateType = "plus" | "minus" | "delete";

type CartAction =
  | {
      type: "UPDATE_ITEM";
      payload: { merchandiseId: string; updateType: UpdateType };
    }
  | {
      type: "ADD_ITEM";
      payload: { variant: ProductVariant; product: Product; quantity: number };
    };

type CartContextType = {
  cartReadFailed?: boolean;
  initialCart: Cart | undefined;
};

const CartContext = createContext<CartContextType | undefined>(undefined);

function calculateItemCost(quantity: number, price: string): string {
  return (Number(price) * quantity).toString();
}

function updateCartItem(
  item: CartItem,
  updateType: UpdateType
): CartItem | null {
  if (updateType === "delete") return null;

  const newQuantity =
    updateType === "plus" ? item.quantity + 1 : item.quantity - 1;
  if (newQuantity === 0) return null;

  const singleItemAmount = Number(item.cost.totalAmount.amount) / item.quantity;
  const newTotalAmount = calculateItemCost(
    newQuantity,
    singleItemAmount.toString()
  );

  return {
    ...item,
    quantity: newQuantity,
    cost: {
      ...item.cost,
      // A previous subtotal is not valid for the new quantity. Wait for Shopify
      // before displaying a discount breakdown; offers may have thresholds.
      subtotalAmount: undefined,
      totalAmount: {
        ...item.cost.totalAmount,
        amount: newTotalAmount,
      },
    },
  };
}

function createOrUpdateCartItem(
  existingItem: CartItem | undefined,
  variant: ProductVariant,
  product: Product,
  addedQuantity = 1
): CartItem {
  const quantity = (existingItem?.quantity ?? 0) + addedQuantity;
  const totalAmount = calculateItemCost(quantity, variant.price.amount);

  const cartItem = {
    id: existingItem?.id,
    quantity,
    cost: {
      totalAmount: {
        amount: totalAmount,
        currencyCode: variant.price.currencyCode,
      },
    },
    merchandise: {
      id: variant.id,
      title: variant.title,
      quantityAvailable: variant.quantityAvailable,
      availableForSale: variant.availableForSale,
      currentlyNotInStock: variant.currentlyNotInStock,
      selectedOptions: variant.selectedOptions,
      product: {
        id: product.id,
        handle: product.handle,
        title: product.title,
        featuredImage: product.featuredImage,
        collections: product.collections,
      },
    },
  };

  // Removed console.log for production - cart item created silently
  return cartItem;
}

function updateCartTotals(
  lines: CartItem[]
): Pick<Cart, "totalQuantity" | "cost"> {
  const totalQuantity = lines.reduce((sum, item) => sum + item.quantity, 0);
  const totalAmount = lines.reduce(
    (sum, item) => sum + Number(item.cost.totalAmount.amount),
    0
  );
  const currencyCode =
    lines[0]?.cost.totalAmount.currencyCode ?? UAE_DIRHAM_CODE;

  return {
    totalQuantity,
    cost: {
      subtotalAmount: { amount: totalAmount.toString(), currencyCode },
      totalAmount: { amount: totalAmount.toString(), currencyCode },
    },
  };
}

function createEmptyCart(): Cart {
  return {
    id: undefined,
    checkoutUrl: "",
    totalQuantity: 0,
    lines: [],
    cost: {
      subtotalAmount: { amount: "0", currencyCode: UAE_DIRHAM_CODE },
      totalAmount: { amount: "0", currencyCode: UAE_DIRHAM_CODE },
    },
  };
}

function cartReducer(state: Cart | undefined, action: CartAction): Cart {
  const currentCart = state || createEmptyCart();

  // Ensure lines is always an array
  const safeLines = Array.isArray(currentCart.lines) ? currentCart.lines : [];

  switch (action.type) {
    case "UPDATE_ITEM": {
      const { merchandiseId, updateType } = action.payload;
      const updatedLines = safeLines
        .map((item) =>
          item.merchandise.id === merchandiseId
            ? updateCartItem(item, updateType)
            : item
        )
        .filter(Boolean) as CartItem[];

      if (updatedLines.length === 0) {
        return {
          ...currentCart,
          lines: [],
          totalQuantity: 0,
          cost: {
            ...currentCart.cost,
            totalAmount: { ...currentCart.cost.totalAmount, amount: "0" },
          },
        };
      }

      return {
        ...currentCart,
        ...updateCartTotals(updatedLines),
        lines: updatedLines,
      };
    }
    case "ADD_ITEM": {
      const { variant, product, quantity } = action.payload;
      const existingItem = safeLines.find(
        (item) => item.merchandise.id === variant.id
      );
      const updatedItem = createOrUpdateCartItem(
        existingItem,
        variant,
        product,
        quantity
      );

      const updatedLines = existingItem
        ? safeLines.map((item) =>
            item.merchandise.id === variant.id ? updatedItem : item
          )
        : [...safeLines, updatedItem];

      return {
        ...currentCart,
        ...updateCartTotals(updatedLines),
        lines: updatedLines,
      };
    }
    default:
      return currentCart;
  }
}

export function CartProvider({
  children,
  initialCart,
  cartReadFailed = false,
}: {
  children: React.ReactNode;
  cartReadFailed?: boolean;
  initialCart: Cart | undefined;
}) {
  const router = useRouter();
  const cartId = initialCart?.id;
  const pathname = usePathname();
  const cartSnapshot = JSON.stringify({ id: initialCart?.id, cost: initialCart?.cost, lines: initialCart?.lines, buyer: initialCart?.buyerIdentity, discounts: initialCart?.discountCodes });
  useEffect(() => {
    if (!cartId) return;
    let cancelled = false;
    let pending = false;
    const reconcile = async () => {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch('/api/cart', { cache: 'no-store' });
        if (!response.ok) return;
        const result = await response.json();
        const fresh = result.cart;
        const snapshot = JSON.stringify({ id: fresh?.id, cost: fresh?.cost, lines: fresh?.lines, buyer: fresh?.buyerIdentity, discounts: fresh?.discountCodes });
        if (!cancelled && result.success && snapshot !== cartSnapshot) router.refresh();
      } catch {
        // Checkout independently verifies the session before returning its URL.
      } finally { pending = false; }
    };
    const stop = watchReturnRefresh(reconcile, pathname.endsWith('/cart'));
    return () => { cancelled = true; stop(); };
  }, [cartId, cartSnapshot, pathname, router]);

  // Ensure cart data is properly structured
  const safeInitialCart = initialCart
    ? {
        ...initialCart,
        lines: Array.isArray(initialCart.lines) ? initialCart.lines : [],
      }
    : undefined;

  return (
    <CartContext.Provider value={{ initialCart: safeInitialCart, cartReadFailed }}>
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error("useCart must be used within a CartProvider");
  }

  const [optimisticCart, updateOptimisticCart] = useOptimistic(
    context.initialCart,
    cartReducer
  );

  // Debug cart state changes
  console.log("🛒 Cart state:", {
    totalQuantity: optimisticCart?.totalQuantity,
    itemCount: optimisticCart?.lines?.length,
    lines: optimisticCart?.lines,
  });

  const updateCartItem = async (
    merchandiseId: string,
    updateType: UpdateType,
    customerId?: string
  ) => {
    console.log("🔄 Cart context: updateCartItem called", {
      merchandiseId,
      updateType,
      customerId
    });

    const current = optimisticCart?.lines?.find(line => line.merchandise.id === merchandiseId);
    if (current && updateType === "plus") assertStockQuantity(current.merchandise, current.quantity + 1);
    // First do the optimistic update for immediate UI feedback
    startTransition(() => {
      console.log(
        "🔄 Cart context: Starting optimistic update for",
        updateType
      );
      updateOptimisticCart({
        type: "UPDATE_ITEM",
        payload: { merchandiseId, updateType },
      });
    });

    // Then call the appropriate server action to persist the change
    try {
      console.log("🔄 Cart context: Calling server action for", updateType);
      const { removeFromCartOptimistic, updateCartQuantityOptimistic } =
        await import("./actions");

      if (updateType === "delete") {
        // Find the line item to get the lineId
        console.log(
          "🔍 Looking for line item with merchandiseId:",
          merchandiseId
        );
        console.log(
          "🔍 Available cart lines:",
          optimisticCart?.lines?.map((line) => ({
            id: line.id,
            merchandiseId: line.merchandise.id,
          }))
        );

        const lineItem = optimisticCart?.lines?.find(
          (line) => line.merchandise.id === merchandiseId
        );
        if (lineItem?.id) {
          console.log("🔍 Found line item:", lineItem.id);
          const result = await removeFromCartOptimistic(lineItem.id, customerId);
          if (!result.success) {
            console.error("❌ Remove server action failed:", result.error);
          } else {
            console.log("✅ Remove server action succeeded");
            trackProduct('remove_from_cart', cartAnalyticsItem(lineItem), lineItem.cost.totalAmount.currencyCode);
          }
        } else {
          console.error("❌ Line item not found for deletion");
          console.error("❌ Searched for merchandiseId:", merchandiseId);
          console.error(
            "❌ Available merchandise IDs:",
            optimisticCart?.lines?.map((line) => line.merchandise.id)
          );
        }
      } else if (updateType === "plus" || updateType === "minus") {
        // Find the line item and calculate new quantity
        const lineItem = optimisticCart?.lines?.find(
          (line) => line.merchandise.id === merchandiseId
        );
        if (lineItem) {
          const newQuantity =
            updateType === "plus"
              ? lineItem.quantity + 1
              : lineItem.quantity - 1;
          // Pass both lineId (may be undefined for new items) and merchandiseId as fallback
          const result = await updateCartQuantityOptimistic(
            lineItem.id || "",
            newQuantity,
            customerId,
            merchandiseId, // Pass merchandiseId as fallback for finding the item
            updateType === 'plus' && await prepareShopifyCartMeasurement()
          );
          if (!result.success) {
            console.error(
              "❌ Update quantity server action failed:",
              result.error
            );
            throw new Error(result.error);
          } else {
            console.log("✅ Update quantity server action succeeded");
            trackProduct(updateType === 'plus' ? 'add_to_cart' : 'remove_from_cart', cartAnalyticsItem(lineItem, 1), lineItem.cost.totalAmount.currencyCode);
            if (updateType === 'plus' && result.analyticsCartId && result.addedQuantity) void trackShopifyAddToCart({
              cartId: result.analyticsCartId, productId: lineItem.merchandise.product.id,
              variantId: merchandiseId, name: lineItem.merchandise.product.title,
              price: Number(lineItem.cost.totalAmount.amount) / lineItem.quantity, quantity: result.addedQuantity,
            });
          }
        } else {
          console.error("❌ Line item not found for quantity update");
        }
      }
    } catch (error) {
      console.error("❌ Error calling server action:", error);
      throw error;
    }
  };

  const addCartItem = async (
    variant: ProductVariant, 
    product: Product, 
    customerId?: string,
    quantity = 1
  ) => {
    console.log("🔄 Cart context: addCartItem called", { variant, product, customerId });

    // Create the cart item for the notification
    const existingItem = optimisticCart?.lines?.find(
      (item) => item.merchandise.id === variant.id
    );
    assertStockQuantity(variant, (existingItem?.quantity ?? 0) + quantity);
    const cartItem = createOrUpdateCartItem(existingItem, variant, product, quantity);

    // First do the optimistic update for immediate UI feedback
    startTransition(() => {
      console.log("🔄 Cart context: Starting optimistic update");
      updateOptimisticCart({ type: "ADD_ITEM", payload: { variant, product, quantity } });
    });

    // Then call the server action to persist the change
    try {
      console.log("🔄 Cart context: Calling server action");
      const { addToCartOptimistic } = await import("./actions");
      const result = await addToCartOptimistic(variant.id, quantity, customerId, await prepareShopifyCartMeasurement());

      if (!result.success) {
        console.error("❌ Server action failed:", result.error);
        throw new Error(result.error || "Failed to add item to cart");
      } else {
        console.log("✅ Server action succeeded");
        if (result.analyticsCartId) void trackShopifyAddToCart({cartId: result.analyticsCartId,
          productId: product.id, variantId: variant.id, name: product.title,
          price: Number(variant.price.amount), quantity});
      }
    } catch (error) {
      console.error("❌ Error calling server action:", error);
      throw error;
    }

    trackProduct("add_to_cart", { item_id: product.id, item_name: product.title, price: Number(variant.price.amount), quantity }, variant.price.currencyCode);
    return cartItem;
  };

  return useMemo(
    () => ({
      cart: optimisticCart,
      cartReadFailed: context.cartReadFailed,
      updateCartItem,
      addCartItem,
    }),
    [optimisticCart, context.cartReadFailed]
  );
}
