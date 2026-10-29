import { scoreProductSelectionPool } from '../apps/server/src/modules/product-selection/scoring.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCreatorCollection, creatorPeriodFields, parseCollectedNumber } from '../apps/server/src/modules/product-selection/creator-importer.ts';
import { importedRowToProduct } from '../apps/server/src/modules/product-selection/providers/imported-product-store.ts';
const item = {
 sourceProductId: '3842458838368387430', title: '真实采集商品', category: '服装', price: {value: 109, raw: '¥109'}, commissionRate: '15%',
 periodMetrics: {'7d': {settlement: '¥10万+', salesVolume: '256', promoters: '50', conversion: '2.5%~5%', views: '9,624', contents: '62'},
 '30d': {settlement: '¥80万+', salesVolume: '9,156', promoters: '406', conversion: '5%~7.5%', views: '14.29万', contents: '527'}},
 videoCount: {'7d': 11, '30d': 30}
};
const root = (products = [item]) => ({sourcePlatform:'巨量百应', targetMode:'creator', products});
const build = (data = root()) => buildCreatorCollection(data, 'test-workspace', 'new-collection.json', '2026-10-09T00:00:00Z');
test('collection numbers preserve exact, lower bound and interval semantics', () => {
 assert.deepEqual(parseCollectedNumber('¥10万+'), {raw: '¥10万+', exact:null, lowerBound:100000});
 assert.equal(parseCollectedNumber('9,156').exact, 9156);
 assert.equal(parseCollectedNumber('1.14万').exact, 11400);
 assert.equal(parseCollectedNumber('15%').exact,15);
 assert.equal(parseCollectedNumber('0').exact,0);
 assert.equal(parseCollectedNumber('2.5%~5%').exact,null);
 assert.equal(parseCollectedNumber('未采集').exact,null);
});
test('stable identity does not depend on title, category or filename', () => {
 const first=build()[0]; const next=build(root([{...item,title:'修改标题',category:'食品饮料'}]))[0];
 assert.equal(first.id,next.id); assert.equal(first.metadata.selectionMode,'creator');
 assert.equal(first.gmv,null); assert.equal(first.metrics.totalPlayCountK,undefined);
 assert.equal((first.metadata.rawCollection as Record<string,unknown>).totalPlayCountK,null);
 assert.equal(first.metadata.importedFrom,'new-collection.json');
});
test('collected main image reaches the product and read provider without changing the original source', () => {
 const source = {...item, mainImageUrl:'https://p9-aio.ecombdimg.com/obj/product-image.jpg'};
 const imported = build(root([source]))[0];
 assert.equal(imported.imageUrl, source.mainImageUrl);
 const raw = imported.metadata.rawCollection as Record<string, unknown>;
 assert.equal(raw.imageUrl, source.mainImageUrl);
 assert.deepEqual(raw.originalCollection, source);
 const visible = importedRowToProduct({id:'uuid',externalId:imported.id,title:imported.title,
  categoryPath:imported.categoryPath,metadata:imported.metadata,metrics:{}},'test-workspace','近30天');
 assert.equal(visible.imageUrl, source.mainImageUrl);
});
test('absent or unsafe images stay missing and legacy image URLs remain supported', () => {
 assert.equal(build()[0].imageUrl,null);
 assert.equal(build(root([{...item,mainImageUrl:null}]))[0].imageUrl,null);
 assert.equal(build(root([{...item,mainImageUrl:'javascript:alert(1)'}]))[0].imageUrl,null);
 assert.equal(build(root([{...item,mainImageUrl:'not a URL'}]))[0].imageUrl,null);
 assert.equal(build(root([{...item,mainImageUrl:null,imageUrl:'https://example.com/legacy.jpg'}]))[0].imageUrl,'https://example.com/legacy.jpg');
});
test('reject empty, duplicate, incorrect mode and unsafe numeric IDs before replacement', () => {
 assert.throws(()=>build(root([]))); assert.throws(()=>build(root([item,item])));
 assert.throws(()=>build({...root(),targetMode:'merchant'}));
 assert.throws(()=>build(root([{...item,sourceProductId:3842458838368387430 as unknown as string}])));
});
test('period metrics remain separate and absent values never borrow another period', () => {
 assert.equal(creatorPeriodFields(item,'近30天').salesCount,9156);
 assert.equal(creatorPeriodFields(item,'近7天').salesCount,256);
 const sparse={...item,periodMetrics:{'30d':item.periodMetrics['30d']}};
 assert.equal(creatorPeriodFields(sparse,'7d').salesCount,null);
});
test('rendered imported product ignores stale materialization and does not treat exposure as video plays', () => {
 const imported=build()[0];
 const row={id:'uuid',externalId:imported.id,title:imported.title,categoryPath:imported.categoryPath,
 metadata:{...imported.metadata,sales:9999,settlement:9999,conversionRate:99,salesCountRaw:'stale',creatorCountRaw:'9999'},
 metrics:{salesCount:9999,settlement:9999,totalPlayCountK:9999}};
 const week=importedRowToProduct(row,'test-workspace','近7天');
 const month=importedRowToProduct(row,'test-workspace','近30天');
 assert.equal(week.sales,256); assert.equal(month.sales,9156);
 assert.equal(week.settlement,null); assert.equal(week.metadata.settlementAmountRaw,'¥10万+');
 assert.equal(month.metadata.settlementAmountRaw,'¥80万+');
 assert.equal(week.conversionRate,null); assert.equal(week.metadata.conversionRateRaw,'2.5%~5%');
 assert.equal(week.metrics.totalPlayCountK,null); assert.equal(week.gmv,null);
 assert.equal(week.metadata.creatorCount,50); assert.equal(month.metadata.creatorCount,406);
 assert.equal(week.metadata.productExposureRaw,'9,624');
 const sparse=build(root([{...item,periodMetrics:{'30d':item.periodMetrics['30d']}}]))[0];
 const sparseRow={...row,metadata:{...sparse.metadata,sales:9156,salesCountRaw:'9,156',settlement:800000},metrics:row.metrics};
 assert.equal(importedRowToProduct(sparseRow,'test-workspace','近7天').sales,null);
 assert.equal(importedRowToProduct(sparseRow,'test-workspace','近7天').metadata.salesCountRaw,null);
});

test('preserve non-standard commission text without inventing an exact rate', () => {
 const p=build(root([{...item,commissionRate:'双佣金15%'}]))[0];
 assert.equal(p.commissionRate,null); assert.equal(p.metadata.commissionRateRaw,'双佣金15%');
 assert.equal(p.metadata.dataPeriod,'近7天');
});

function scoredCollection(source: typeof item, displayPeriod = '近7天') {
 const imported = build(root([source]))[0];
 const product = importedRowToProduct({id:'uuid', externalId:imported.id, title:imported.title,
  categoryPath:imported.categoryPath, metadata:{...imported.metadata, recentMonthSettlementWan:9999, recentWeekSettlementWan:9999},
  metrics:{recentMonthSettlementWan:9999, recentWeekSettlementWan:9999}}, 'test-workspace', displayPeriod);
 return scoreProductSelectionPool([product])[0];
}
test('collected settlement lower bounds calculate estimated component scores, not missing inputs', () => {
 for (const period of ['近7天','近30天']) {
  const product = scoredCollection(item, period);
  const scoring = product.metadata.scoring as {estimatedFields:string[];settlementCalculationMode:string;nonExactFields?:string[];missingFields:string[];recentWeekShare:number|null;recentMonthSettlementScore:number;recentWeekShareScore:number};
  assert.deepEqual(scoring.estimatedFields, ['recentMonthSettlementWan','recentWeekSettlementWan']);
  assert.equal(scoring.settlementCalculationMode,'lower_bound');
  assert.equal(scoring.nonExactFields,undefined);
  assert.equal(scoring.missingFields.includes('recentMonthSettlementWan'),false);
  assert.equal(scoring.missingFields.includes('recentWeekSettlementWan'),false);
  assert.equal(scoring.missingFields.includes('totalPlayCountK'),true);
  assert.equal(scoring.recentWeekShare,0.125);
  assert.equal(scoring.recentMonthSettlementScore,0);
  assert.equal(scoring.recentWeekShareScore,0);
  assert.equal(product.metrics.recentMonthSettlementWan,80);
  assert.equal(product.metrics.recentWeekSettlementWan,10);
  assert.equal(product.metadata.settlementAmountRaw,period === '近7天' ? '¥10万+' : '¥80万+');
  assert.equal(product.settlement,null);
  assert.equal(product.score,null);
 }
});
test('exact period settlement amounts score both periods independently of selected display period', () => {
 const exact = {...item,periodMetrics:{'7d':{...item.periodMetrics['7d'],settlement:'¥60万'},'30d':{...item.periodMetrics['30d'],settlement:'¥200万'}}};
 for (const period of ['近7天','近30天']) {
  const product = scoredCollection(exact,period);
  assert.equal(product.metrics.recentMonthSettlementWan,200);
  assert.equal(product.metrics.recentWeekSettlementWan,60);
  const scoring = product.metadata.scoring as {recentWeekShare:number;recentMonthSettlementScore:number;nonExactFields?:string[];estimatedFields?:string[];settlementCalculationMode?:string};
  assert.equal(scoring.recentWeekShare,0.3);
  assert.equal(scoring.recentMonthSettlementScore,55);
  assert.equal(scoring.nonExactFields,undefined);
  assert.equal(scoring.estimatedFields,undefined);
  assert.equal(scoring.settlementCalculationMode,undefined);
 }
});
test('a truly absent 7d settlement remains missing and never borrows the 30d amount', () => {
 const product=scoredCollection({...item,periodMetrics:{...item.periodMetrics,'7d':{...item.periodMetrics['7d'],settlement:''}}});
 const scoring = product.metadata.scoring as {missingFields:string[];estimatedFields:string[];recentWeekShare:number|null};
 assert.deepEqual(scoring.estimatedFields,['recentMonthSettlementWan']);
 assert.equal(scoring.recentWeekShare,null);
 assert.equal(scoring.missingFields.includes('recentWeekSettlementWan'),true);
});

test('mixed exact and lower-bound amounts estimate the ratio without changing collected data', () => {
 const source={...item,periodMetrics:{'7d':{...item.periodMetrics['7d'],settlement:'¥60万+'},'30d':{...item.periodMetrics['30d'],settlement:'¥200万'}}};
 const product=scoredCollection(source);
 const scoring=product.metadata.scoring as {estimatedFields:string[];recentWeekShare:number;recentMonthSettlementScore:number;recentWeekShareScore:number};
 assert.deepEqual(scoring.estimatedFields,['recentWeekSettlementWan']);
 assert.equal(scoring.recentWeekShare,0.3);
 assert.equal(scoring.recentMonthSettlementScore,55);
 assert.equal(scoring.recentWeekShareScore,60);
 assert.deepEqual((product.metadata.rawCollection as Record<string,unknown>).periodMetrics,source.periodMetrics);
});
test('estimated settlement can compute a weighted total when independent efficiency inputs exist', () => {
 const product=scoredCollection({...item,periodMetrics:{'7d':{...item.periodMetrics['7d'],settlement:'¥60万+'},'30d':{...item.periodMetrics['30d'],settlement:'¥200万+'}}});
 const result=scoreProductSelectionPool([{...product,metrics:{...product.metrics,categorySettlementWan:10,totalPlayCountK:100}}])[0];
 const scoring=result.metadata.scoring as {estimatedFields:string[];missingFields:string[]};
 assert.equal(result.score,74.5);
 assert.equal(scoring.estimatedFields.length,2);
 assert.deepEqual(scoring.missingFields,[]);
 assert.equal(result.metadata.dataQuality,'partial');
});
test('zero lower bound and unsupported intervals do not fabricate a valid ratio', () => {
 const zero=scoredCollection({...item,periodMetrics:{...item.periodMetrics,'30d':{...item.periodMetrics['30d'],settlement:'¥0+'}}});
 const zeroScoring=zero.metadata.scoring as {recentMonthSettlementScore:number;recentWeekShare:number|null;missingFields:string[]};
 assert.equal(zero.metrics.recentMonthSettlementWan,0);
 assert.equal(zeroScoring.recentMonthSettlementScore,0);
 assert.equal(zeroScoring.recentWeekShare,null);
 assert.equal(zeroScoring.missingFields.includes('recentMonthSettlementWanMustBePositive'),true);
 const range=scoredCollection({...item,periodMetrics:{...item.periodMetrics,'30d':{...item.periodMetrics['30d'],settlement:'¥80万~120万'}}});
 const rangeScoring=range.metadata.scoring as {nonExactFields:string[];estimatedFields:string[];recentWeekShare:number|null};
 assert.equal(range.metrics.recentMonthSettlementWan,null);
 assert.deepEqual(rangeScoring.nonExactFields,['recentMonthSettlementWan']);
 assert.deepEqual(rangeScoring.estimatedFields,['recentWeekSettlementWan']);
 assert.equal(rangeScoring.recentWeekShare,null);
});
