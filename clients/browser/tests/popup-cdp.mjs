// A new tab can close the popup before CDP answers. Only the expected page proves activation.
export async function enterList(send,opening,closed) {
  const key={key:'Enter',code:'Enter',windowsVirtualKeyCode:13};
  const dispatch=async()=>{
    try {
      await send('Input.dispatchKeyEvent',{...key,type:'keyDown',text:'\r'});
    } finally {
      if (!await closed()) await send('Input.dispatchKeyEvent',{...key,type:'keyUp'});
    }
  };
  const [press,page]=await Promise.allSettled([dispatch(),opening]);
  if (press.status==='rejected' && (page.status==='rejected' || !await closed())) throw press.reason;
  if (page.status==='rejected') throw page.reason;
  return page.value;
}

export function popupSender(cdp,session,timeout=4000) {
  let seq=0;
  return function send(method,params) {
    const sessionId=session(), id=++seq, late=Error(method);
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',listener);};
      const fail=error=>{cleanup();reject(error);};
      const listener=e=>{
        if(e.sessionId!==sessionId)return;
        const msg=JSON.parse(e.message);
        if(msg.id!==id)return;
        cleanup();
        if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
      };
      const timer=setTimeout(()=>fail(late),timeout);
      cdp.on('Target.receivedMessageFromTarget',listener);
      cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(fail);
    });
  };
}
