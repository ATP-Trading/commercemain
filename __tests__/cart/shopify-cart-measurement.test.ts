// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/shopify/server', () => ({ addToCart: mock.add, updateCart: mock.update, removeFromCart: mock.remove, getCart: mock.get, createCart: vi.fn(), getCollectionProducts: vi.fn(), updateCartBuyerIdentity: vi.fn() }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }));
vi.mock('@/lib/shopify/customer-account-oauth', () => ({ getValidAccessToken: vi.fn() }));
import { addToCartOptimistic, updateCartQuantityOptimistic } from '@/components/cart/actions';
const id = 'gid://shopify/Cart/test';
beforeEach(() => {
 vi.resetAllMocks();
 mock.get.mockResolvedValue({ id: id + '?key=secret', lines: [{ id: 'line', quantity: 2, merchandise: { id: 'variant' } }] });
 mock.add.mockResolvedValue({ id: id + '?key=secret' });
 mock.update.mockResolvedValue({ id: id + '?key=secret' });
});
it('adds the requested quantity once with consent and strips the cart secret', async () => {
 expect(await addToCartOptimistic('variant', 3, undefined, true)).toEqual({success:true, analyticsCartId:id});
 expect(mock.add).toHaveBeenCalledTimes(1); expect(mock.add).toHaveBeenCalledWith([{merchandiseId:'variant', quantity:3}], true);
});
it('uses actual server line and delta for a consented increase', async () => {
 expect(await updateCartQuantityOptimistic('stale', 4, undefined, 'variant', true)).toEqual({success:true,analyticsCartId:id,addedQuantity:2});
 expect(mock.update).toHaveBeenCalledTimes(1); expect(mock.update).toHaveBeenCalledWith([{id:'line',merchandiseId:'variant',quantity:4}],true);
});
it('does not request analytics for decreases or report them as additions', async () => {
 expect(await updateCartQuantityOptimistic('line', 1, undefined, 'variant', true)).toEqual({success:true});
 expect(mock.update).toHaveBeenCalledTimes(1); expect(mock.update).toHaveBeenCalledWith([{id:'line',merchandiseId:'variant',quantity:1}],false);
});
it('does not report an addition after a rejected mutation', async () => {
 mock.update.mockRejectedValue(Error('STOCK_LIMIT'));
 expect(await updateCartQuantityOptimistic('line', 9, undefined, 'variant', true)).toMatchObject({success:false});
});
