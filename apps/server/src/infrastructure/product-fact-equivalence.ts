// Conservative catalog equivalence, not a semantic guess or a rewrite of source evidence.
const normalize=(value:string)=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,'');
const aliases:Record<string,string>={capacity:'capacity',volume:'capacity','容量':'capacity','容积':'capacity',
  weight:'weight',mass:'weight','重量':'weight','净重':'net-weight','net-weight':'net-weight',netweight:'net-weight',
  length:'length','长度':'length',width:'width','宽度':'width',height:'height','高度':'height',
  price:'price','价格':'price','售价':'sale-price',saleprice:'sale-price','sale-price':'sale-price',
  quantity:'quantity','数量':'quantity',brand:'brand','品牌':'brand'};
export const canonicalFactAttribute=(value:string)=>{const key=normalize(value);return Object.hasOwn(aliases,key)?aliases[key]:key;};
const dimensions:Record<string,string>={capacity:'volume',weight:'mass','net-weight':'mass',length:'length',width:'length',height:'length'};
const units:Record<string,{dimension:string;factor:bigint}>={
  ml:{dimension:'volume',factor:1n},'毫升':{dimension:'volume',factor:1n},l:{dimension:'volume',factor:1000n},'升':{dimension:'volume',factor:1000n},
  g:{dimension:'mass',factor:1n},'克':{dimension:'mass',factor:1n},kg:{dimension:'mass',factor:1000n},'千克':{dimension:'mass',factor:1000n},'公斤':{dimension:'mass',factor:1000n},
  mm:{dimension:'length',factor:1n},'毫米':{dimension:'length',factor:1n},cm:{dimension:'length',factor:10n},'厘米':{dimension:'length',factor:10n},
  m:{dimension:'length',factor:1000n},'米':{dimension:'length',factor:1000n},
};
export function canonicalFactValue(attribute:string,value:string,unit:string){
  const normalizedValue=normalize(value),normalizedUnit=normalize(unit),key=canonicalFactAttribute(attribute);
  const dimension=Object.hasOwn(dimensions,key)?dimensions[key]:undefined;
  const definition=Object.hasOwn(units,normalizedUnit)?units[normalizedUnit]:undefined;
  if(dimension&&definition?.dimension===dimension&&/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?$/.test(normalizedValue)){
    const [whole,fraction='']=normalizedValue.split('.');
    const scaled=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));
    return ['quantity',dimension,(scaled*definition.factor).toString()].join(':');
  }
  return ['literal',normalizedValue,normalizedUnit].join('\0');
}
