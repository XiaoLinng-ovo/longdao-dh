import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function AccountActionDialog({title,busy,onClose,children}:{title:string;busy:boolean;onClose():void;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null),id=useId();
  useEffect(()=>{ref.current?.showModal();return()=>ref.current?.close();},[]);
  return <dialog ref={ref} className="account-dialog" aria-labelledby={id} onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><h3 id={id}>{title}</h3><button className="account-dialog-close" type="button" aria-label="关闭" title="关闭" disabled={busy} onClick={onClose}><X size={18}/></button></header>
    {children}
  </dialog>;
}
