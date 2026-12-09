namespace EditorCore{
  export function projectFrames(frames:Layer[][],width:number,height:number,durationMs:number):SpriteDocument{
    const doc:SpriteDocument={width,height,layers:[],frames:[],cels:[],buffers:[],tags:[]};
    const layers=new Set<number>(),buffers=new Map<Uint8ClampedArray,string>();
    frames.forEach((frame,index)=>{
      const frameId=String(index);doc.frames.push({id:frameId,durationMs});
      for(const layer of frame){
        const layerId=String(layer.id),kind=layer.kind??'layer';
        if(!layers.has(layer.id)){
          layers.add(layer.id);doc.layers.push({id:layerId,name:layer.name,parentId:layer.parentId===undefined?null:String(layer.parentId),kind,visible:layer.visible,locked:layer.locked??false,opacity:layer.opacity,blend:layer.blend??'normal'});
        }
        if(kind==='group')continue;
        let bufferId=buffers.get(layer.pixels);
        if(bufferId===undefined){bufferId=String(doc.buffers.length);buffers.set(layer.pixels,bufferId);doc.buffers.push({id:bufferId,width,height,rgba:layer.pixels});}
        doc.cels.push({layerId,frameId,bufferId,x:0,y:0,opacity:1});
      }
    });
    return doc;
  }
  export function blendChannel(mode:BlendMode,backdrop:number,source:number){
    switch(mode){
      case 'multiply':return backdrop*source;
      case 'screen':return backdrop+source-backdrop*source;
      case 'overlay':return backdrop<=0.5?2*backdrop*source:1-2*(1-backdrop)*(1-source);
      case 'soft-light':return source<=0.5?backdrop-(1-2*source)*backdrop*(1-backdrop):backdrop+(2*source-1)*((backdrop<=0.25?((16*backdrop-12)*backdrop+4)*backdrop:Math.sqrt(backdrop))-backdrop);
      case 'darken':return Math.min(backdrop,source);
      case 'lighten':return Math.max(backdrop,source);
      case 'difference':return Math.abs(backdrop-source);
      default:return source;
    }
  }
  function compositePixels(output:Uint8ClampedArray,width:number,height:number,source:Uint8ClampedArray,sourceWidth:number,sourceHeight:number,x:number,y:number,opacity:number,mode:BlendMode,clip?:Rect){
    const minRow=Math.max(0,-y,clip?clip.y-y:0);
    const maxRow=Math.min(sourceHeight,height-y,clip?clip.y+clip.h-y:sourceHeight);
    const minCol=Math.max(0,-x,clip?clip.x-x:0);
    const maxCol=Math.min(sourceWidth,width-x,clip?clip.x+clip.w-x:sourceWidth);
    for(let row=minRow;row<maxRow;row++)for(let col=minCol;col<maxCol;col++){
      const from=(row*sourceWidth+col)*4,to=((row+y)*width+col+x)*4;
      const alpha=source[from+3]/255*opacity;if(!alpha)continue;
      const backdrop=output[to+3]/255,combined=alpha+backdrop*(1-alpha);
      for(let channel=0;channel<3;channel++){
        const above=source[from+channel]/255,below=output[to+channel]/255;
        output[to+channel]=255*(alpha*((1-backdrop)*above+backdrop*blendChannel(mode,below,above))+backdrop*(1-alpha)*below)/combined;
      }
      output[to+3]=combined*255;
    }
  }
  function intersectRect(a:Rect,b:Rect):Rect|null{
    const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
    const r=Math.min(a.x+a.w,b.x+b.w),bot=Math.min(a.y+a.h,b.y+b.h);
    return r>x&&bot>y?{x,y,w:r-x,h:bot-y}:null;
  }
  export function composeFrame(doc:TimelineDoc,frameId:string,purpose:'edit'|'export',region:Rect={x:0,y:0,w:doc.width,h:doc.height},override?:{layerId:string;rgba:Uint8ClampedArray},workspace?:Map<string|null,Uint8ClampedArray<ArrayBuffer>>){
    const {w:width,h:height}=region,children=new Map<string|null,LayerDef[]>(),buffers=new Map(doc.buffers.map(buffer=>[buffer.id,buffer]));
    const cels=new Map(doc.cels.filter(cel=>cel.frameId===frameId).map(cel=>[cel.layerId,cel]));
    for(const layer of doc.layers){const siblings=children.get(layer.parentId)??[];siblings.push(layer);children.set(layer.parentId,siblings);}
    const render=(parent:string|null,ancestors:Set<string>,region:Rect,clip?:Rect,workspace?:Map<string|null,Uint8ClampedArray<ArrayBuffer>>):Uint8ClampedArray<ArrayBuffer>=>{
      const {w:width,h:height}=region;
      let output=workspace?.get(parent);
      if(output?.length===width*height*4)output.fill(0);
      else{output=new Uint8ClampedArray(width*height*4);workspace?.set(parent,output);}
      for(const layer of children.get(parent)??[]){
        if(!layer.visible||layer.opacity<=0||ancestors.has(layer.id)||(purpose==='export'&&layer.kind==='reference'))continue;
        let layerClip=clip;
        if(layer.bounds&&layer.clipChildren!==false){
          const localBounds:Rect={x:layer.bounds.x-region.x,y:layer.bounds.y-region.y,w:layer.bounds.w,h:layer.bounds.h};
          layerClip=clip?intersectRect(clip,localBounds)??{x:0,y:0,w:0,h:0}:localBounds;
          if(layerClip.w<=0||layerClip.h<=0)continue;
        }
        const subChildren=children.get(layer.id);
        if(layer.kind==='group'){
          compositePixels(output,width,height,render(layer.id,new Set([...ancestors,layer.id]),region,layerClip,workspace),width,height,0,0,layer.opacity,layer.blend,layerClip);
        }else if(subChildren?.length){
          const temp=new Uint8ClampedArray(width*height*4);
          const cel=cels.get(layer.id),buffer=cel&&buffers.get(cel.bufferId);
          if(override?.layerId===layer.id)compositePixels(temp,width,height,override.rgba,width,height,0,0,cel?.opacity??1,'normal',layerClip);
          else if(cel&&buffer)compositePixels(temp,width,height,buffer.rgba,buffer.width,buffer.height,cel.x-region.x,cel.y-region.y,cel.opacity,'normal',layerClip);
          const childOut=render(layer.id,new Set([...ancestors,layer.id]),region,layerClip);
          compositePixels(temp,width,height,childOut,width,height,0,0,1,'normal',layerClip);
          compositePixels(output,width,height,temp,width,height,0,0,layer.opacity,layer.blend,layerClip);
        }else{
          const cel=cels.get(layer.id),buffer=cel&&buffers.get(cel.bufferId);
          if(override?.layerId===layer.id)compositePixels(output,width,height,override.rgba,width,height,0,0,layer.opacity*(cel?.opacity??1),layer.blend,layerClip);
          else if(cel&&buffer)compositePixels(output,width,height,buffer.rgba,buffer.width,buffer.height,cel.x-region.x,cel.y-region.y,layer.opacity*cel.opacity,layer.blend,layerClip);
        }
      }
      return output;
    };
    const hasHierarchy=doc.layers.some(layer=>layer.kind==='group'||layer.parentId!==null);
    if(override||workspace||width*height<=65536||!children.has(null)||!hasHierarchy)
      return render(null,new Set(),region,undefined,workspace);
    const output=new Uint8ClampedArray(width*height*4);
    const rows=Math.max(1,Math.floor(65536/width));
    for(let row=0;row<height;row+=rows){
      const strip={...region,y:region.y+row,h:Math.min(rows,height-row)};
      output.set(render(null,new Set(),strip),row*width*4);
    }
    return output;
  }
  export function composeLayerSubtree(doc:TimelineDoc,frameId:string,rootLayerId:string):{width:number;height:number;rgba:Uint8ClampedArray<ArrayBuffer>}|null{
    const root=doc.layers.find(l=>l.id===rootLayerId);
    if(!root)return null;
    const region:Rect=root.bounds?{...root.bounds}:{x:0,y:0,w:doc.width,h:doc.height};
    const subIds=new Set([rootLayerId,...EditorCore.Timeline.descendantLayerIds(doc,rootLayerId)]);
    const subDoc:TimelineDoc={
      ...doc,
      layers:doc.layers.filter(l=>subIds.has(l.id)).map(l=>l.id===rootLayerId?{...l,parentId:null}:l),
    };
    return {width:region.w,height:region.h,rgba:composeFrame(subDoc,frameId,'export',region)};
  }
  export function composeOnion(doc:SpriteDocument,frameIndex:number,before:number,after:number,opacity:number){
    const {width,height}=doc,result=new Uint8ClampedArray(width*height*4);
    for(let index=Math.max(0,frameIndex-before);index<=Math.min(doc.frames.length-1,frameIndex+after);index++){
      if(index===frameIndex)continue;
      const pixels=composeFrame(doc,doc.frames[index].id,'export'),past=index<frameIndex;
      for(let offset=0;offset<pixels.length;offset+=4){pixels[offset]=past?255:0;pixels[offset+1]=0;pixels[offset+2]=past?0:255;}
      compositePixels(result,width,height,pixels,width,height,0,0,opacity/Math.abs(index-frameIndex),'normal');
    }
    return result;
  }
  let checkerCache:{key:string;pattern:CanvasPattern|null}|null=null;
  export function drawChecker(ctx:CanvasRenderingContext2D,w:number,h:number,step:number,theme:string){
    const key=`${theme}:${step}`;
    if(!checkerCache||checkerCache.key!==key){
      const tile=document.createElement('canvas');tile.width=step*2;tile.height=step*2;
      const tctx=tile.getContext('2d')!;
      const light=theme==='dark'?'#2a2b2f':'#ececef';
      const dark=theme==='dark'?'#1f2023':'#dcdce2';
      tctx.fillStyle=light;tctx.fillRect(0,0,step*2,step*2);
      tctx.fillStyle=dark;tctx.fillRect(step,0,step,step);tctx.fillRect(0,step,step,step);
      checkerCache={key,pattern:ctx.createPattern(tile,'repeat')};
    }
    if(checkerCache.pattern){ctx.fillStyle=checkerCache.pattern;ctx.fillRect(0,0,w,h);}
  }
  export function compositeLayers(compCanvas:HTMLCanvasElement,layerCanvas:HTMLCanvasElement,width:number,height:number,layers:Layer[],activeLayerId:number,overrideActive?:Uint8ClampedArray<ArrayBuffer>|null):HTMLCanvasElement{
    if(compCanvas.width!==width||compCanvas.height!==height){compCanvas.width=width;compCanvas.height=height;}
    if(layerCanvas.width!==width||layerCanvas.height!==height){layerCanvas.width=width;layerCanvas.height=height;}
    const cctx=compCanvas.getContext('2d')!;
    const lctx=layerCanvas.getContext('2d')!;
    cctx.clearRect(0,0,width,height);
    for(const layer of layers){
      if(!layer.visible||layer.opacity<=0)continue;
      const src=(overrideActive&&layer.id===activeLayerId)?overrideActive:layer.pixels;
      lctx.putImageData(new ImageData(src,width,height),0,0);
      cctx.save();cctx.globalAlpha=layer.opacity;cctx.drawImage(layerCanvas,0,0);cctx.restore();
    }
    return compCanvas;
  }
  export function compositeFrameToCanvas(frameLayers:Layer[],targetW:number,targetH:number){
    const out=document.createElement('canvas');out.width=targetW;out.height=targetH;
    const octx=out.getContext('2d')!;
    const tmp=document.createElement('canvas');tmp.width=targetW;tmp.height=targetH;
    const tctx=tmp.getContext('2d')!;
    for(const l of frameLayers){
      if(!l.visible||l.opacity<=0)continue;
      tctx.putImageData(new ImageData(l.pixels,targetW,targetH),0,0);
      octx.save();octx.globalAlpha=l.opacity;octx.drawImage(tmp,0,0);octx.restore();
    }
    return out;
  }
}
