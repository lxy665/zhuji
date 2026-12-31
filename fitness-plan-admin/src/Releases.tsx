import { useEffect, useRef, useState, type FormEvent } from 'react';
import { type AdminSession, errorText } from './api';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { GlassSelect } from './GlassSelect';
import { cardMaterial } from './liquid-card';
import { chinaDateTime, useData } from './useData';

type Release = { version:string; notes:string; size:number; published:string; sha256:string; reuse?:string };
const mb = (bytes:number) => (bytes/1048576).toFixed(1)+' MB';
const chunkSize = 512*1024;

async function encode(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

type Decision = { version:string; withdraw?:boolean; notes?:string; confirm:()=>Promise<void> };

export function Releases({session,open,report}:{session:AdminSession;open:boolean;report:(label:string)=>void}) {
  const [decision, ask] = useState<Decision>();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layout = grid.current;
    const editor = layout?.querySelector<HTMLElement>('.release-panel');
    if (!open || !layout || !editor) return;
    const measure = () => layout.style.setProperty('--editor-height', editor.getBoundingClientRect().height + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editor, { box: 'border-box' });
    return () => observer.disconnect();
  }, [open]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState('');
  useEffect(() => {
    if (decision && open) dialog.current?.showModal();
    else { dialog.current?.close(); if (!open) ask(undefined); }
  }, [decision,open]);
  const [refresh, reload] = useState(0);
  const {data,error} = useData<{items:Release[]}>(session,open?'/admin/releases':null,refresh);
  const [reuse,choose] = useState('');
  const [file,setFile] = useState<File>();
  const [progress,update] = useState<number>();
  const [message,notice] = useState('');
  const [failure,fail] = useState('');
  const rows = data?.items ?? [];
  const source = rows.find(r=>r.version===reuse);
  const busy = progress !== undefined;
  useEffect(() => {
    report(busy ? '发布 v'+target+' · '+progress+'%' : !open && target ? (failure?'发布失败':'已发布 v'+target) : '');
    if(open && !busy && target) setTarget('');
    return () => report('');
  },[busy,progress,report,open,target,failure]);
  useEffect(() => {
    if (!busy) return;
    const warn = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  },[busy]);
  async function withdraw(version:string) {
    fail(''); notice('');
    try {
      await session.post('/admin/releases/withdraw',{version});
      choose('');reload(n=>n+1);notice('已撤回复用版本');
    } catch(e) { fail(errorText(e)); }
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const version = String(fields.get('version')).trim();
    const notes = String(fields.get('notes')).trim();
    fail('');notice('');
    if(!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version)||!notes) return fail('请填写三段式版本号和更新说明');
    if(rows.length && version.localeCompare(rows[0].version,'en',{numeric:true})<=0) return fail('请输入高于当前最新版本的版本号');
    if(!source && (!file || !file.name.toLowerCase().endsWith('.apk') || !file.size || file.size>268435456)) return fail('请选择 256 MB 以内的 APK 文件');
    ask({version,notes,confirm:async () => {
    setTarget(version); update(0);
    try {
      let upload:string|undefined;
      if(!source && file) {
        upload=crypto.randomUUID();
        for(let offset=0;offset<file.size;offset+=chunkSize){
          const content=await encode(file.slice(offset,offset+chunkSize));
          const {received}=await session.post<{received:number}>('/admin/releases/chunk',{upload,offset,content});
          update(Math.floor(received*100/file.size));
        }
      }
      await session.post('/admin/releases/publish',{version,notes,size:source?.size??file?.size,upload,reuse:reuse||undefined});
      form.reset(); setFile(undefined); choose(''); reload(n=>n+1); notice('v'+version+' 已发布，用户下次检查更新时可见。');
    } catch(e) { fail(errorText(e)); } finally { update(undefined); }
    }});
  }
  return <div className="release-page" hidden={!open}>
    <dialog className="release-dialog" ref={dialog} aria-labelledby="release-title"
      onCancel={()=>ask(undefined)} onClick={e=>{if(e.target===e.currentTarget)ask(undefined)}}>
      {decision && <section>
        <span className="release-kicker">铸己 · Android</span>
        <h2 id="release-title">{decision.withdraw?'撤回更新':'发布新版本'} v{decision.version}</h2>
        {decision.withdraw ? <p>停止此版本的更新提醒。原安装包和历史统计会保留。</p> : <>
          <div className="release-summary">
            <strong>{source?'复用 v'+source.version:file?.name} · {mb(source?.size??file?.size??0)}</strong>
            <p>{decision.notes}</p>
          </div>
          <p>{source?'复用不会改变安装后的版本号。':''}发布后，使用旧版的用户将在检查更新时收到提示。</p>
        </>}
        <footer>
          <GlassButton type="button" className="secondary" onClick={()=>ask(undefined)}>取消</GlassButton>
          <GlassButton type="button" onClick={()=>{ask(undefined);void decision.confirm()}}>{decision.withdraw?'确认撤回':'确认发布'}</GlassButton>
        </footer>
      </section>}
    </dialog>
    <h1>版本发布</h1>
    <div className="release-grid" ref={grid}>
      <LiquidGlass as="section" {...cardMaterial} className="product-card release-panel">
        <h2>发布 Android 更新</h2>
        <form onSubmit={submit}>
          <label>版本号<input name="version" placeholder="例如 3.3.12" required disabled={busy}/></label>
          <label>安装包<GlassSelect value={reuse} onValueChange={v=>{if(!busy) choose(v)}}>
            <option value="">上传新 APK</option>{rows.map(r=><option key={r.version} value={r.version}>复用 v{r.version} · {mb(r.size)}</option>)}
          </GlassSelect></label>
          {source?<p>复用现有文件不会改变安装后的版本号。仅建议用于验证更新流程。</p>:
            <label className="apk-file">{file?file.name+' · '+mb(file.size):'选择正式签名的 APK · 最大 256 MB'}
              <input aria-label="选择 APK" type="file" accept=".apk" disabled={busy} onChange={e=>setFile(e.target.files?.[0])}/>
            </label>}
          <label>更新说明<textarea name="notes" disabled={busy} rows={5} required maxLength={1200} placeholder="用户将在更新弹窗中看到这些内容"/></label>
          {busy && <><progress max={100} value={progress}/><small>可以切换其他菜单。请保留此标签页并保持登录。</small></>}
          <GlassButton type="submit" disabled={busy || !data}>{busy?'正在发布 '+progress+'%':'确认发布'}</GlassButton>
          {message && <p role="status">{message}</p>}
          {(failure||error) && <p role="alert" className="error">{failure||error}</p>}
        </form>
      </LiquidGlass>
      <LiquidGlass as="section" {...cardMaterial} className="product-card release-panel release-history">
        <h2 id="release-history-heading">发布历史</h2>
        <div className="product-card__body release-history-list" role="region" aria-labelledby="release-history-heading" tabIndex={0}>
        {data && !rows.length && <p>暂无发布记录。首次发布后，版本号会出现在统计筛选中。</p>}
        {rows.map((r,i)=><article key={r.version}>
          <h3>v{r.version} {!i && <small>当前推送</small>}</h3>
          <span>{chinaDateTime(r.published)} · {mb(r.size)} {r.reuse && ' · 复用 v'+r.reuse}</span>
          <p>{r.notes}</p>
          <a href={'/api/app/releases/'+r.sha256+'.apk'}>下载 APK ↓</a>
          {!i && r.reuse && <GlassButton disabled={busy} type="button" onClick={()=>ask({version:r.version,withdraw:true,confirm:()=>withdraw(r.version)})}>撤回复用版本</GlassButton>}
        </article>)}
        </div>
      </LiquidGlass>
    </div>
  </div>;
}
