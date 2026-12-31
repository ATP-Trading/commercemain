"use client"

import { createContext, useContext, useState, useEffect, useRef, ReactNode } from "react"
import { Label } from "@/components/ui/label"
import { Minus, Plus } from "lucide-react"
import { useCart } from "@/components/cart/cart-context"
import { useTranslations, useLocale } from "next-intl"
import { m, LazyMotion, domAnimation } from "framer-motion"

import type { Product } from "@/lib/shopify/types"
import { useSelectedVariant } from "@/hooks/use-selected-variant"
import { useInventoryQuantity } from "@/lib/hooks/use-inventory-quantity"
import { remainingStock } from "@/lib/shopify/inventory-limit"

// Context for sharing quantity state
interface QuantityContextType {
  quantity: number
  pending: boolean
  setPending: (pending: boolean) => void
  submitting: { current: boolean }
  inventory: ReturnType<typeof useInventoryQuantity>
  setQuantity: (quantity: number) => void
}

const QuantityContext = createContext<QuantityContextType | undefined>(undefined)

export function QuantityProvider({ children, product }: { children: ReactNode; product: Product }) {
  const { selectedVariantId, selectedVariant } = useSelectedVariant(product)
  const inventory = useInventoryQuantity(selectedVariantId)
  const { cart } = useCart()
  const inCart = cart?.lines?.filter(line => line.merchandise.id === selectedVariant?.id).reduce((sum, line) => sum + line.quantity, 0) ?? 0
  const remaining = remainingStock(inventory.stock ?? selectedVariant, inCart)
  const [selection, setSelection] = useState({ variant: selectedVariant?.id, quantity: 1 })
  const requested = selection.variant === selectedVariant?.id ? selection.quantity : 1
  const quantity = remaining === 0 ? 0 : Math.max(1, Math.min(requested, remaining ?? requested))
  // Store the clamped value once, for both selectors. Restore one when stock becomes available.
  useEffect(() => {
    setSelection(previous => {
      const next = previous.variant === selectedVariant?.id ? Math.max(1, Math.min(previous.quantity, remaining ?? previous.quantity)) : 1
      return previous.variant === selectedVariant?.id && previous.quantity === next ? previous : { variant: selectedVariant?.id, quantity: next }
    })
  }, [selectedVariant?.id, remaining])
  const setQuantity = (value: number) => {
    if (Number.isSafeInteger(value)) setSelection({ variant: selectedVariant?.id, quantity: Math.max(1, Math.min(value, remaining ?? value)) })
  }

  const [pending, setPending] = useState(false)
  const submitting = useRef(false)

  return (
    <QuantityContext.Provider value={{ quantity, setQuantity, inventory, pending, setPending, submitting }}>
      {children}
    </QuantityContext.Provider>
  )
}

export function useQuantity() {
  const context = useContext(QuantityContext)
  if (context === undefined) {
    throw new Error("useQuantity must be used within a QuantityProvider")
  }
  return context
}

interface QuantitySelectorProps {
  product: Product
  className?: string
}

export function QuantitySelector({ product, className }: QuantitySelectorProps) {
  const { quantity, setQuantity, inventory } = useQuantity()
  const { cart } = useCart()

  const { selectedVariant } = useSelectedVariant(product)
  const cartQuantity = cart?.lines?.filter(line => line.merchandise.id === selectedVariant?.id).reduce((sum, line) => sum + line.quantity, 0) ?? 0
  const remaining = remainingStock(inventory.stock ?? selectedVariant, cartQuantity)
  const max = remaining
  const min = remaining === 0 ? 0 : 1
  const handleQuantityChange = (newQuantity: number) => {
    if (Number.isSafeInteger(newQuantity) && remaining !== 0) setQuantity(Math.max(min, Math.min(newQuantity, max ?? newQuantity)))
  }

  const incrementQuantity = () => {
    handleQuantityChange(quantity + 1)
  }

  const decrementQuantity = () => {
    handleQuantityChange(quantity - 1)
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = Number(e.target.value)
    handleQuantityChange(value)
  }

  const t = useTranslations('product')
  const ar = useLocale() === 'ar'

  return (
    <LazyMotion features={domAnimation}>
      <div className={`space-y-2 ${className}`}>
        <div className="flex items-center justify-between mb-2">
          <Label className="text-sm font-semibold text-neutral-800">
            {t('quantity')}
          </Label>
          {cartQuantity > 0 && (
            <m.span
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              className="text-xs text-[#d4af37] font-medium bg-[#d4af37]/10 px-2 py-0.5 rounded-full border border-[#d4af37]/20"
            >
              {cartQuantity} {t('inCart')}
            </m.span>
          )}
        </div>

        {inventory.error && <p role="alert" className="text-sm">{ar ? "تعذر التحقق من المخزون." : "Stock could not be checked."} <button type="button" onClick={inventory.refetch} className="underline">{ar ? "أعد المحاولة" : "Try again"}</button></p>}
        {!inventory.error && remaining !== undefined && <p role="status" className="text-sm text-neutral-600">{remaining === 0 ? (ar ? "لا توجد كمية إضافية متاحة." : "No more available to add.") : (ar ? `${cartQuantity ? "المتبقي للإضافة" : "المتوفر"}: ${remaining.toLocaleString("ar-AE-u-nu-arab")}` : `${remaining} ${cartQuantity ? "more available to add" : "available"}`)}</p>}
        <div className="w-fit">
          <div className="inline-flex items-center overflow-hidden rounded-xl border-2 border-neutral-300 bg-white shadow-sm">
            <m.button
              whileTap={{ scale: 0.9 }}

              type="button"
              aria-label={ar ? "تقليل الكمية" : "Decrease quantity"}
              onClick={decrementQuantity}
              disabled={quantity <= min || inventory.isLoading || !!inventory.error}
              className="flex h-11 w-11 sm:h-14 sm:w-14 items-center justify-center bg-neutral-100 text-neutral-950 transition-colors hover:bg-atp-gold/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-900 disabled:cursor-not-allowed disabled:bg-neutral-50 disabled:text-neutral-400"
            >
              <Minus className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.5} />
            </m.button>

            {/* Subtle separator */}
            <div className="h-8 w-px bg-neutral-300" />

            <input
              aria-label={t("quantity")}
              type="number"
              min={min}
              max={max}
              disabled={inventory.isLoading || !!inventory.error || remaining === 0}
              value={quantity}
              onChange={handleInputChange}
              className="h-11 w-12 sm:h-14 sm:w-16 text-center border-0 bg-white text-neutral-950 text-base sm:text-xl font-semibold tabular-nums caret-[#d4af37] focus:outline-none focus:ring-2 focus:ring-inset focus:ring-neutral-900 [-moz-appearance:_textfield] [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none p-0 selection:bg-[#d4af37]/30"
            />

            {/* Subtle separator */}
            <div className="h-8 w-px bg-neutral-300" />

            <m.button
              whileTap={{ scale: 0.9 }}

              type="button"
              aria-label={ar ? "زيادة الكمية" : "Increase quantity"}
              onClick={incrementQuantity}
              disabled={inventory.isLoading || !!inventory.error || (remaining !== undefined && quantity >= remaining)}
              className="flex h-11 w-11 sm:h-14 sm:w-14 items-center justify-center bg-neutral-100 text-neutral-950 transition-colors hover:bg-atp-gold/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-900 disabled:cursor-not-allowed disabled:bg-neutral-50 disabled:text-neutral-400"
            >
              <Plus className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.5} />
            </m.button>
          </div>
        </div>
      </div>
    </LazyMotion>
  )
}
