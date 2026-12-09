namespace ProjectNotesDrawer {
  export type Ref = {
    projectId: string;
    variantId?: string;
    sourceRevision?: string;
    resourceKey?: string;
    scope?: 'family';
    familyId?: string;
    partId?: string;
    boneId?: string;
    faceId?: string;
    slotId?: string;
    layerId?: string;
    frameId?: string;
    sourceId?: string;
    missing?: boolean;
    uvRect?: {x:number;y:number;width:number;height:number};
  };
  export type Note = {id:string;body:string;targets:Ref[];createdAt:string;updatedAt:string};
  export type Location = {ref:Ref;missing:boolean;region:NonNullable<Ref['uvRect']>|null;
    destination?:{variantId:string;resourceKey?:string;presetId?:string;model?:boolean}|null};
  export type Marker = {id:string;reasonCode:string;sourceRef:Ref;targetRef:Ref;originalTargetRef?:Ref;region?:Ref['uvRect'];status:string};
  export type Snapshot = {notes:Note[];markers:Marker[]};
  export type Change =
    | {kind:'saveNote';id?:string;body:string;target?:Ref}
    | {kind:'deleteNote';id:string}
    | {kind:'markerStatus';id:string;status:string}
    | {kind:'rebindMarker';id:string;side:'sourceRef'|'targetRef';target:Ref};

  export type Session = {
    read:()=>Promise<Snapshot>;
    write:(change:Change)=>Promise<Snapshot>;
    exists:(ref:Ref)=>Promise<boolean>;
    locate:(ref:Ref)=>Promise<boolean>;
    currentTarget:()=>Ref|undefined;
  };

  export function mount(dialog:HTMLDialogElement,t:(key:string)=>string) {
    const content=dialog.querySelector<HTMLElement>('.project-notes-content')!;
    const message=dialog.querySelector<HTMLElement>('[role="status"]')!;
    const add=dialog.querySelector<HTMLButtonElement>('[data-notes-add]')!;
    let generation=0;

    function button(key:string,run:()=>void) {
      const node=document.createElement('button');
      node.type='button';
      node.textContent=t(key);
      node.onclick=run;
      return node;
    }

    return async function open(session:Session,filter?:Ref) {
      const version=++generation;
      const active=()=>dialog.open&&generation===version;
      const showError=(error:unknown)=>{if(active())message.textContent=String(error);};
      let busy=false;
      const drafts=new Map<string|undefined,string>();
      async function write(change:Change) {
        if(busy||!active())return;
        busy=true;
        add.disabled=true;
        content.inert=true;
        message.textContent='';
        try {
          const updated=await session.write(change);
          if(active()){
            if(change.kind==='saveNote'||change.kind==='deleteNote')drafts.delete(change.id);
            render(updated);
          }
        } catch(error) {showError(error);}
        finally {
          busy=false;
          if(active()){content.inert=false;add.disabled=false;}
        }
      }

      const matches=(ref:Ref)=>!filter||(
        filter.projectId===ref.projectId&&filter.variantId===ref.variantId&&filter.resourceKey===ref.resourceKey
        &&filter.familyId===ref.familyId&&(!filter.slotId||filter.slotId===ref.slotId)
        &&(filter.sourceId??'pack')===(ref.sourceId??'pack')
      );
      function targetRow(ref:Ref) {
        const row=document.createElement('div');
        row.className='project-notes-target';
        const label=document.createElement('span');
        label.textContent=[ref.resourceKey??ref.familyId,ref.partId,ref.slotId,ref.layerId,ref.frameId].filter(Boolean).join(' / ');
        const link=button('projectNotes.locate',()=>void session.locate(ref).then(found=>{
          if(!active())return;
          if(found)dialog.close();
          else message.textContent=t('projectNotes.missing');
        }).catch(showError));
        link.disabled=true;
        row.append(label,link);
        void session.exists(ref).then(found=>{
          if(!active()||!row.isConnected)return;
          link.disabled=!found;
          link.textContent=t(found?'projectNotes.locate':'projectNotes.missing');
        }).catch(showError);
        return row;
      }

      function noteEditor(note?:Note) {
        const row=document.createElement('section');
        if(!note)row.dataset.newNote='';
        const body=document.createElement('textarea');
        body.value=drafts.get(note?.id)??note?.body??'';
        body.oninput=()=>drafts.set(note?.id,body.value);
        body.setAttribute('aria-label',t('projectNotes.body'));
        const target=filter??session.currentTarget();
        row.append(body,button('projectNotes.save',()=>{
          if(!body.value.trim()){message.textContent=t('projectNotes.bodyRequired');return;}
          void write({kind:'saveNote',id:note?.id,body:body.value,target:note?undefined:target});
        }));
        if(note) {
          row.append(button('projectNotes.delete',()=>void write({kind:'deleteNote',id:note.id})));
          note.targets.forEach(ref=>row.append(targetRow(ref)));
        }
        return row;
      }

      function render(snapshot:Snapshot) {
        content.replaceChildren();
        const notes=snapshot.notes.filter(note=>!filter||note.targets.some(matches));
        const markers=snapshot.markers.filter(marker=>matches(marker.targetRef)||matches(marker.sourceRef));
        if(!notes.length&&!markers.length&&!drafts.has(undefined))content.textContent=t('projectNotes.empty');
        notes.forEach(note=>content.append(noteEditor(note)));
        if(drafts.has(undefined))content.prepend(noteEditor());
        markers.forEach(marker=>{
          const row=document.createElement('section');
          const reason=document.createElement('strong');
          reason.textContent=marker.reasonCode;
          const status=document.createElement('select');
          status.setAttribute('aria-label',t('projectNotes.markerStatus'));
          for(const value of new Set(['open','resolved','dismissed',marker.status])) {
            status.add(new Option(t(`projectNotes.status.${value}`),value));
          }
          status.value=marker.status;
          status.onchange=()=>{
            const next=status.value;
            status.value=marker.status;
            void write({kind:'markerStatus',id:marker.id,status:next});
          };
          row.append(reason,status);
          for(const side of ['sourceRef','targetRef'] as const) {
            const ref=marker[side];
            const link=targetRow(side==='targetRef'&&marker.region&&!marker.originalTargetRef?{...ref,uvRect:marker.region}:ref);
            const rebind=button(side==='sourceRef'?'projectNotes.rebindSource':'projectNotes.rebind',()=>{
              const target=session.currentTarget();
              if(target)void write({kind:'rebindMarker',id:marker.id,side,target});
            });
            rebind.disabled=!session.currentTarget();
            link.append(rebind);
            row.append(link);
          }
          content.append(row);
        });
      }

      content.replaceChildren();
      content.inert=false;
      message.textContent=t('projectNotes.loading');
      add.disabled=true;
      add.onclick=()=>{
        const existing=content.querySelector<HTMLTextAreaElement>('[data-new-note] textarea');
        if(existing){existing.focus();return;}
        drafts.set(undefined,'');
        if(!content.childElementCount)content.replaceChildren();
        const row=noteEditor();
        content.prepend(row);
        row.querySelector('textarea')?.focus();
      };
      if(!dialog.open)dialog.showModal();
      try {
        const snapshot=await session.read();
        if(active()){message.textContent='';render(snapshot);add.disabled=false;}
      } catch(error) {showError(error);}
    };
  }
}
