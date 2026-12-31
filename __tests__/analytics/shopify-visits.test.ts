// @vitest-environment node
import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest';
import {handleShopifyVisitRequest, selectShopifyCookies, hostOnlyShopifyCookie} from '../../lib/analytics/shopify-visit-proxy';

const mocked = vi.hoisted(() => ({send: vi.fn(async () => {}), values: vi.fn(() => ({uniqueToken:'provider-user', visitToken:'provider-visit', consent:'opaque'}))}));
vi.mock('@shopify/hydrogen-react/analytics', () => ({sendShopifyAnalytics:mocked.send, getClientBrowserParameters:()=>({url:'unsafe', path:'unsafe', search:'unsafe', referrer:'unsafe', title:'unsafe', userAgent:'test', navigationType:'navigate', navigationApi:'PerformanceNavigationTiming'})}));
vi.mock('@shopify/hydrogen-react/tracking-utils', () => ({getTrackingValues:mocked.values}));
const ORIGIN='https://www.atpgroupservices.ae';
const SHOP='gid://shopify/Shop/72307441902';
const config={origin:ORIGIN, domain:'example.myshopify.com', token:'server-secret'};
const request=(body:unknown={purpose:'page'}, headers:Record<string,string>={})=>new Request(ORIGIN+'/api/analytics/shopify', {method:'POST',headers:{origin:ORIGIN,'content-type':'application/json','x-vercel-forwarded-for':'192.0.2.1','x-atp-analytics-consent':'v2',...headers},body:JSON.stringify(body)});
const provider=()=>new Response(JSON.stringify({data:{consentManagement:{cookies:{cookieDomain:ORIGIN}}}}),{status:200,headers:{'Server-Timing':'_y;desc="user", _s;desc="visit", _cmp;desc="consent"','Set-Cookie':'_shopify_analytics=opaque; HttpOnly; Domain=.example.myshopify.com'}});
const noFetch=vi.fn();
afterEach(()=>vi.unstubAllGlobals());

describe('narrow Shopify tracking gateway',()=>{
 it.each([
  ['foreign origin',{purpose:'page'},{origin:'https://evil.example'},403],
  ['missing consent header',{purpose:'page'},{'x-atp-analytics-consent':'false'},403],
  ['refused analytics',{analytics:false},{},400],
  ['arbitrary GraphQL',{analytics:true,query:'mutation { notAllowed }'},{},400],
  ['wrong content type',{purpose:'page'},{'content-type':'text/plain'},415],
  ['oversized body',{purpose:'page'},{'content-length':'9999'},413],
 ] as const)('rejects %s',async(_name,body,headers,status)=>{
  noFetch.mockClear(); const response=await handleShopifyVisitRequest(request(body,headers),config,noFetch);
  expect(response.status).toBe(status); expect(noFetch).not.toHaveBeenCalled();
 });
 it('forwards only Shopify-owned cookies, not customer/cart/app cookies',()=>{
  expect(selectShopifyCookies('cartId=secret; _shopify_analytics=opaque; account=secret')).toBe('_shopify_analytics=opaque');
  const value=hostOnlyShopifyCookie('_shopify_analytics=opaque%2Bvalue; Domain=.myshopify.com; HttpOnly; Path=/');
  expect(value).toContain('opaque%2Bvalue');expect(value).toContain('HttpOnly');expect(value).toContain('Secure');expect(value).not.toContain('Domain=');
  expect(hostOnlyShopifyCookie('auth=private')).toBeNull();
 });
 it('returns uncached tracking headers without exposing the token or upstream body',async()=>{
  const fetcher=vi.fn(async()=>provider());
  const response=await handleShopifyVisitRequest(request(),config,fetcher);
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store');
  expect(response.headers.getSetCookie()).toHaveLength(1);expect(await response.json()).toEqual({ok:true,shopId:SHOP});
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://example.myshopify.com/api/unstable/graphql.json');
 });
 it('never persists analytics cookies during the permission check',async()=>{
  const response=await handleShopifyVisitRequest(request({purpose:'bootstrap'}),config,async()=>provider());
  expect(response.headers.getSetCookie()).toEqual([]);
 });
 it('contains outages without touching checkout',async()=>{
  expect((await handleShopifyVisitRequest(request(),config,async()=>{throw Error('offline');})).status).toBe(503);
  expect((await handleShopifyVisitRequest(request(),config,async()=>new Response('{}',{status:500}))).status).toBe(503);
 });
 it('requires modern tracking headers before reporting success',async()=>{
  const p=provider();p.headers.delete('server-timing');
  expect((await handleShopifyVisitRequest(request(),config,async()=>p)).status).toBe(503);
 });
 it('withdraws only host-local analytics cookies without a provider call',async()=>{
  noFetch.mockClear();const r=await handleShopifyVisitRequest(new Request(ORIGIN+'/api/analytics/shopify',{method:'DELETE',headers:{origin:ORIGIN,'x-vercel-forwarded-for':'192.0.2.1','x-atp-analytics-consent':'v2'}}),config,noFetch);
  expect(r.status).toBe(204);expect(r.headers.getSetCookie()).toHaveLength(2);expect(noFetch).not.toHaveBeenCalled();
 });
});

describe('consent-aware storefront visits',()=>{
 let data:Map<string,string>;
 let browser:{location:URL};
 let fetcher:ReturnType<typeof vi.fn>;
 beforeEach(()=>{
  vi.resetModules();mocked.send.mockClear();mocked.values.mockReturnValue({uniqueToken:'provider-user',visitToken:'provider-visit',consent:'opaque'});
  data=new Map([['atp-analytics-consent','granted'],['atp-google-ads-consent-v1','granted']]);
  browser={location:new URL(ORIGIN+'/en/product/mores-collagen?utm_source=google&gclid=Test123&email=private')};
  Object.assign(browser,{Shopify:{customerPrivacy:{getRegion:()=> 'AE',analyticsProcessingAllowed:()=>true}}});vi.stubGlobal('window',browser);vi.stubGlobal('location',browser.location);
  vi.stubGlobal('localStorage',{getItem:(k:string)=>data.get(k)||null,setItem:(k:string,v:string)=>data.set(k,v)});
  vi.stubGlobal('document',{title:'Collagen',referrer:'https://www.google.com/?q=private'});
  fetcher=vi.fn(async()=>new Response(JSON.stringify({ok:true,shopId:SHOP}),{headers:{'server-timing':`_y;desc="${mocked.values().uniqueToken}", _s;desc="${mocked.values().visitToken}", _cmp;desc="${mocked.values().consent}"`}}));vi.stubGlobal('fetch',fetcher);
 });
 const load=()=>import('../../lib/analytics/shopify-visits');
 const accept=async()=>{const m=await load();m.setShopifyVisitConsent(true);return m;};
 it.each(['ar','en'])('records %s cart events without enabling Google or Meta',async locale=>{
  browser.location=new URL(ORIGIN+'/'+locale+'/product/dna-hya-facial-cleanser');vi.stubGlobal('location',browser.location);
  const m=await load();
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/test',productId:'1',variantId:'2',name:'DNA HYA',price:120,quantity:1});
  expect(mocked.send.mock.calls.map((call:any)=>call[0].eventName)).toEqual(['PAGE_VIEW','ADD_TO_CART']);
  expect((mocked.send.mock.calls[1]?.[0] as any).payload).toMatchObject({acceptedLanguage:locale.toUpperCase(),marketingAllowed:false,saleOfDataAllowed:false});
  expect(m.shopifyCheckoutConsent()).toEqual({analytics:true,marketing:false,preferences:false,saleOfData:false});
  const ga=await import('@/lib/analytics/ga4');const meta=await import('@/lib/analytics/meta');
  expect(ga.analyticsAllowed()).toBe(false);expect(ga.googleAdsAllowed()).toBe(false);expect(meta.marketingAllowed()).toBe(false);
 });
 it.each(['denied','region-required','missing-provider','dnt','gpc','staff'])('suppresses cart and checkout analytics for %s',async reason=>{
  if(reason==='denied')data.set('atp-shopify-analytics-consent-v1','denied');
  if(reason==='region-required')Object.assign(browser,{Shopify:{customerPrivacy:{getRegion:()=> 'DE',analyticsProcessingAllowed:()=>false}}});
  if(reason==='missing-provider')Object.assign(browser,{Shopify:{customerPrivacy:{getRegion:()=> '',analyticsProcessingAllowed:()=>false}}});
  if(reason==='dnt')vi.stubGlobal('navigator',{doNotTrack:'1'});
  if(reason==='gpc')vi.stubGlobal('navigator',{globalPrivacyControl:true});
  if(reason==='staff')vi.stubGlobal('sessionStorage',{getItem:()=> 'off'});
  const m=await load();
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/test',productId:'1',variantId:'2',name:'DNA HYA',price:120,quantity:1});
  expect(mocked.send).not.toHaveBeenCalled();expect(m.shopifyCheckoutConsent().analytics).toBe(false);
 });
 it('prepares consented session cookies before cart mutation and does not duplicate page views',async()=>{
  const m=await load();
  expect(await m.prepareShopifyCartMeasurement()).toBe(true);
  expect(await m.prepareShopifyCartMeasurement()).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/test',productId:'1',variantId:'2',name:'DNA HYA',price:120,quantity:2});
  expect(mocked.send.mock.calls.map((call:any)=>call[0].eventName)).toEqual(['PAGE_VIEW','ADD_TO_CART']);
  m.setShopifyVisitConsent(false);
  expect(await m.prepareShopifyCartMeasurement()).toBe(false);
 });
 it('uses Shopify regional permission with advertising disabled and no banner choice',async()=>{
  const {measurementMode}=await import('@/lib/analytics/measurement-mode');
  expect(measurementMode()).toBe('off');
  const m=await load(); expect(m.shopifyCheckoutConsent().analytics).toBe(true);
  m.setShopifyVisitConsent(true); expect(m.shopifyCheckoutConsent().analytics).toBe(true);
  m.setShopifyVisitConsent(false); expect(m.shopifyCheckoutConsent().analytics).toBe(false);
 });
 it('does not treat legacy Google consent as Shopify consent',async()=>{data.set('atp-shopify-analytics-consent-v1','denied');await (await load()).trackShopifyPageView();expect(fetcher).not.toHaveBeenCalled();});
 it('records only a public page with sanitized URL and correct shop identity',async()=>{
  await (await accept()).trackShopifyPageView();expect(mocked.send).toHaveBeenCalledTimes(1);
  const event=mocked.send.mock.calls[0]?.[0] as any;
  expect(event.eventName).toBe('PAGE_VIEW');expect(event.payload.shopId).toBe(SHOP);
  expect(event.payload.url).toBe(ORIGIN+'/en/product/mores-collagen?utm_source=google');
  expect(event.payload.url).not.toContain('gclid'); expect(event.payload.url).not.toContain('email');
  expect(JSON.stringify(event)).not.toContain('private');expect(event.payload.marketingAllowed).toBe(false);
 });
 it('deduplicates concurrent effects, rerenders, and advertising-only changes',async()=>{
  const m=await accept();await Promise.all([m.trackShopifyPageView(),m.trackShopifyPageView()]);data.set('atp-google-ads-consent-v1','denied');await m.trackShopifyPageView();
  expect(mocked.send).toHaveBeenCalledTimes(1);expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it.each(['/ar/account/orders/private','/en/search','/en/checkouts/private'])('does not measure private path %s',async path=>{
  browser.location=new URL(ORIGIN+path);vi.stubGlobal('location',browser.location);await (await accept()).trackShopifyPageView();expect(fetcher).not.toHaveBeenCalled();
 });
 it('never sends preview visits',async()=>{
  browser.location=new URL('https://preview.vercel.app/en');vi.stubGlobal('location',browser.location);await (await accept()).trackShopifyPageView();expect(fetcher).not.toHaveBeenCalled();
 });
 it('stops after refusal and during pending network requests',async()=>{
  const m=await accept();let finish:(r:Response)=>void=()=>{};
  fetcher.mockImplementation((_url:string,options:RequestInit)=>options.method==='DELETE'?Promise.resolve(new Response(null,{status:204})):new Promise(r=>{finish=r;}));
  const pending=m.trackShopifyPageView();m.setShopifyVisitConsent(false);finish(new Response(JSON.stringify({ok:true,shopId:SHOP})));await pending;
  expect(mocked.send).not.toHaveBeenCalled();expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(true);
 });
 it('does not send mock identifiers or invent a session',async()=>{
  mocked.values.mockReturnValue({uniqueToken:'00000000-no-consent',visitToken:'visit',consent:'denied'});await (await accept()).trackShopifyPageView();expect(mocked.send).not.toHaveBeenCalled();
 });
 it('reads Shopify headers without browser performance entries or legacy cookies',async()=>{
  vi.stubGlobal('performance',{getEntriesByType:()=>[]});
  const m=await load();
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/test',productId:'1',variantId:'2',name:'DNA',price:120,quantity:1});
  expect(mocked.send).toHaveBeenCalledTimes(2);
  expect(m.readShopifyTrackingHeader('_y;desc="u", _s;desc="s", _cmp;desc="c"')).toEqual({uniqueToken:'u',visitToken:'s',consent:'c'});
  expect(m.readShopifyTrackingHeader('_y;desc="u"')).toBeNull();
 });
 it('never substitutes stale SDK values when the response has no session',async()=>{
  fetcher.mockImplementation(async()=>new Response(JSON.stringify({ok:true,shopId:SHOP})));
  await (await load()).trackShopifyPageView();expect(mocked.send).not.toHaveBeenCalled();
 });
 it('does not interrupt shopping when measurement fails',async()=>{
  fetcher.mockRejectedValue(new Error('offline'));await expect((await accept()).trackShopifyPageView()).resolves.toBeUndefined();expect(mocked.send).not.toHaveBeenCalled();
 });
 it('links successful cart additions to the real Shopify session without cart secrets',async()=>{
  const m=await accept();
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/cart-token',productId:'gid://shopify/Product/1',variantId:'gid://shopify/ProductVariant/2',name:'Sunscreen',price:180,quantity:2});
  expect(mocked.send.mock.calls.map((call:any)=>call[0].eventName)).toEqual(['PAGE_VIEW','ADD_TO_CART']);
  const event=mocked.send.mock.calls[1]?.[0] as any;
  expect(event.payload).toMatchObject({cartId:'gid://shopify/Cart/cart-token',visitToken:'provider-visit',totalValue:360});
  expect(event.payload.products[0]).toMatchObject({quantity:2,productGid:'gid://shopify/Product/1'});
  await m.trackShopifyAddToCart({cartId:'gid://shopify/Cart/cart-token?key=secret',productId:'1',variantId:'2',name:'Sunscreen',price:180,quantity:1});
  expect(mocked.send).toHaveBeenCalledTimes(2);
 });
 it('does not replay a cart action without consent',async()=>{
  data.set('atp-shopify-analytics-consent-v1','denied');await (await load()).trackShopifyAddToCart({cartId:'gid://shopify/Cart/test',productId:'1',variantId:'2',name:'Sunscreen',price:180,quantity:1});
  expect(fetcher).not.toHaveBeenCalled();expect(mocked.send).not.toHaveBeenCalled();
 });

});
