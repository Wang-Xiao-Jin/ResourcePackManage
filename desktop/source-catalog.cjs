const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');

const editions=['java','bedrock'];
const digestBytes=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
function required(value){
  if(typeof value!=='string'||!value.trim())throw new TypeError('Missing source identity field');
  return value;
}
function sourceRef({sourceId,edition,distribution,gameVersion,channel,revision,digest=null}){
  if(!editions.includes(edition))throw new TypeError('Unknown source edition');
  if(digest!==null&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(digest))throw new TypeError('Invalid source digest');
  return {sourceId:required(sourceId),edition,distribution:required(distribution),gameVersion:required(gameVersion),
    channel:required(channel),revision:required(revision),digest};
}
function variantRef({variantId,targetGameVersion,edition='java',sources=[]}){
  if(!editions.includes(edition))throw new TypeError('Unknown variant edition');
  const refs=sources.map(sourceRef);
  if(refs.some(ref=>ref.edition!==edition))throw new TypeError('Source edition differs from variant');
  return {variantId:required(variantId),targetGameVersion:required(targetGameVersion),edition,sources:refs};
}
function sameSource(left,right){
  return !!left&&!!right&&Object.keys(sourceRef(left)).every(key=>(left[key]??null)===(right[key]??null));
}
function coverage(ref,keys,capabilities={}){
  const counts={};
  for(const key of keys){
    const type=/\.png$/i.test(key)?'texture':/\.(ogg|wav|fsb)$/i.test(key)?'audio':
      /(?:^|\/)(?:models|geo)\//.test(key)?'model':/\.(json|mcmeta|lang)$/i.test(key)?'text':'binary';
    counts[type]=(counts[type]??0)+1;
  }
  return ['texture','audio','model','text','binary'].map(resourceType=>{
    const count=counts[resourceType]??0;
    return {edition:ref.edition,gameVersion:ref.gameVersion,resourceType,count,read:count>0,
      edit:count>0&&capabilities[resourceType]?.edit===true,export:count>0&&capabilities[resourceType]?.export===true,
      reason:count?'available':'missing-from-source'};
  });
}
async function atomicWrite(file,bytes){
  await fs.mkdir(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.part';
  try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}
  finally{await fs.rm(temp,{force:true});}
}
module.exports={sourceRef,variantRef,sameSource,coverage,digestBytes,atomicWrite};
