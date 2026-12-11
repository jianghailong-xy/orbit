const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const runner={id:'machine1',name:'Lab Mac',displayName:'Lab Mac',online:true,status:'ONLINE',lastHeartbeatAt:new Date().toISOString(),reposRoot:'/Users/dev/repos',capabilities:['dir-probe/v1','create-workdir/v1','clone-workdir/v1'],engines:[{engine:'claude',installed:true,auth:'yes'}],maxConcurrent:4};
const workspace={id:'workspace1',name:'Orbit Docs',runnerId:runner.id,runner,workDir:'/Users/dev/repos/orbit-docs',enabled:true,enableWorktree:true,repoUrl:'https://github.com/example/orbit-docs'};
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
try {
for (const [device,width,height] of [['desktop',1280,900],['mobile',393,852]]) {
let firstRun=false; const page=await browser.newPage({viewport:{width,height}});
page.on('pageerror',e=>console.error(e.message));
await page.addInitScript(()=>localStorage.setItem('orbit_token','baseline.'+btoa(JSON.stringify({sub:'visual-fixture'}))+'.fixture'));
await page.route('**/api/**',async route=>{
const p=new URL(route.request().url()).pathname.replace(/^\/api/,'');
const data={'/auth/setup-status':{needsSetup:false},'/auth/capabilities':{},'/integrations/github':{available:true,connected:false,installations:[]},'/sessions/listing':{entries:[],folders:[],next:null},'/users/me':{id:'visual-fixture',email:'review@example.test',name:'Review Account',preferences:{}},'/runners':[runner],'/workspaces':firstRun?[]:[workspace],'/workspaces/workspace1':workspace,'/managed-runner':{state:'NONE'}}[p];
if(p.includes('/stream'))return route.fulfill({status:200,contentType:'text/event-stream',body:''});
await route.fulfill({json:data??([])});
});
for(const [key,path,expected] of [['create','/settings/workspaces/new','Pick the machine first'],['setup','/settings/workspaces/new?machine=machine1','New workspace'],['settings','/settings/workspaces/workspace1','Location'],['composer','/workspaces/workspace1/new','Orbit Docs'],['onboarding','/runners/machine1/new','Welcome']]){
firstRun=key==='onboarding'; await page.goto('http://127.0.0.1:52626'+path);
await page.getByText(expected,{exact:false}).first().waitFor({timeout:20000}).catch(async e=>{throw Error(key+': '+await page.locator('body').innerText())});
await page.evaluate(()=>document.fonts.ready);
await page.locator('#boot').waitFor({state:'detached',timeout:15000});
await page.screenshot({path:'docs/mocks/workspace-machines/before/'+key+'-'+device+'.png'});
console.log(device,key,(await page.locator('body').innerText()).slice(0,950).replaceAll('\n',' | '));
}
await page.close();
}
} finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
