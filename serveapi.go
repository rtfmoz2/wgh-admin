package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
)

// serveapi: the POST actions, the JSON state, the live socket, and the
// page's CSS and JS.

// handleAPIStart starts the form's command as a child of serve. It
// refuses unknown commands and flags (serveBuildArgs), held hosts, and
// a second start while one runs — naming what's running, with Wait and
// Stop on the page it redirects back to.
// runPage renders the Run tab with f's values and an optional message.
func (s *serve) runPage(w http.ResponseWriter, r *http.Request, f serveForm, code int, msg string) {
	var preview, refused, display string
	if f.command != "" {
		_, prev, disp, err := serveBuildArgs(s.plan, s.planFile, s.sources, f)
		if err != nil {
			refused = err.Error()
		} else {
			display = disp
			preview = previewOutput(prev)
			suite := ""
			if f.command != "build" && f.command != "run" {
				suite = f.command
			}
			if f.command != "build" {
				if held := heldHosts(s.plan, f.only, suite); len(held) > 0 {
					var names []string
					for h, holder := range held {
						names = append(names, h+" is held by "+holder)
					}
					refused = strings.Join(names, "; ") + "; wgh-lab stop, or wait for it"
				}
			}
		}
	}
	var msgBox string
	if msg != "" {
		msgBox = `<div class="refused">` + esc(msg) + `</div>`
	}
	body := msgBox + runFormHTML(s.token, f) + previewHTML(display, preview, refused, s.token)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(code)
	fmt.Fprint(w, s.chrome("Run", r, s.pillText(), body))
}

// handleAPIStart starts the form's command as a child of serve. It
// refuses unknown commands and flags (serveBuildArgs), held hosts, and
// a second start while one runs — naming what's running, with Wait and
// Stop on the page. Success redirects back to the Run tab.
func (s *serve) handleAPIStart(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(w, r) {
		return
	}
	f := serveFormFrom(r)
	child, _, display, err := serveBuildArgs(s.plan, s.planFile, s.sources, f)
	if err != nil {
		s.runPage(w, r, f, http.StatusBadRequest, err.Error())
		return
	}
	if f.command != "build" {
		suite := ""
		if f.command != "run" {
			suite = f.command
		}
		if held := heldHosts(s.plan, f.only, suite); len(held) > 0 {
			var names []string
			for h, holder := range held {
				names = append(names, h+" is held by "+holder)
			}
			s.runPage(w, r, f, http.StatusConflict, strings.Join(names, "; ")+"; wgh-lab stop, or wait for it")
			return
		}
	}
	cmd, err := serveStartChild(child)
	if err != nil {
		s.runPage(w, r, f, http.StatusInternalServerError, "can't start: "+err.Error())
		return
	}
	if err := s.startRun(display, cmd); err != nil {
		if cmd.Process != nil {
			cmd.Process.Kill()
		}
		s.runPage(w, r, f, http.StatusConflict, err.Error())
		return
	}
	http.Redirect(w, r, "/?msg="+url.QueryEscape("started "+display), http.StatusSeeOther)
}

// handleAPIStop: Stop asks the run to finish (wgh-lab stop), Stop now
// interrupts it (stop -force).
func (s *serve) handleAPIStop(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(w, r) {
		return
	}
	r.ParseForm()
	msg := s.stopRun(r.FormValue("force") != "")
	http.Redirect(w, r, "/?msg="+url.QueryEscape(msg), http.StatusSeeOther)
}

// handleAPIState: the running command for the header pill.
func (s *serve) handleAPIState(w http.ResponseWriter, r *http.Request) {
	type run struct {
		Display string `json:"display"`
		Started string `json:"started"`
	}
	out := map[string]any{"running": nil}
	if rr := s.runningState(); rr != nil {
		out["running"] = run{Display: rr.display, Started: rr.started.Format(time.RFC3339)}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}

// liveMsg is one /live update: new log lines, whether the results
// changed, and the header pill.
type liveMsg struct {
	Log     []string `json:"log"`
	Results bool     `json:"results"`
	Pill    string   `json:"pill"`
}

// handleLive pushes new lab.log lines and result changes over a
// WebSocket, as the spec's /live does: the server follows the log file
// as tail -F does, and notices new results by fingerprinting the
// database every few seconds.
func (s *serve) handleLive(w http.ResponseWriter, r *http.Request) {
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{"*"}})
	if err != nil {
		return
	}
	defer c.Close(websocket.StatusNormalClosure, "")
	ctx := r.Context()
	s.mu.Lock()
	off, key := s.logOff, s.resKey
	s.mu.Unlock()
	// A fresh socket starts at the tail, not the whole history.
	lines, newOff := readLogTail(off)
	if off == 0 && len(lines) > 30 {
		lines = lines[len(lines)-30:]
	}
	off = newOff
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	send := func(first []string) error {
		if first == nil {
			lines, off = readLogTail(off)
		} else {
			lines = first
		}
		newKey := resultsKey()
		changed := newKey != key
		key = newKey
		msg, _ := json.Marshal(liveMsg{Log: lines, Results: changed, Pill: s.pillText()})
		s.mu.Lock()
		s.logOff, s.resKey = off, key
		s.mu.Unlock()
		return c.Write(ctx, websocket.MessageText, msg)
	}
	if err := send(lines); err != nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := send(nil); err != nil {
				return
			}
		}
	}
}

// serveStyle serves the page's CSS.
func serveStyle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	fmt.Fprint(w, serveCSS)
}

// serveAppJS serves the page's JS: results sorting and the live socket.
func serveAppJS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	fmt.Fprint(w, serveJS)
}

// serveCSS is the Proxmox dark look: panel #262626 on #1a1a1a, blue
// #0060a4 for selection and primary actions, warn and crit for held
// and failed, monospace for logs and commands.
const serveCSS = `:root{--app:#1a1a1a;--panel:#262626;--head:#333;--border:#404040;--text:#f2f2f2;--muted:#8c8c8c;--blue:#0060a4;--blue-hi:#0078cf;--blue-dk:#004a80;--link:#4db5ff;--ok:#57c785;--warn:#ffae0b;--crit:#ce3c3c;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{font-family:Helvetica,Arial,sans-serif;font-size:13px;background:var(--app);color:var(--text);margin:0;height:100vh;display:flex;flex-direction:column}
header.top{display:flex;align-items:center;gap:1em;background:#0d0d0d;border-bottom:1px solid var(--border);padding:.45em 1em}
header.top .logo{font-weight:bold;font-size:14px}
header.top .logo span{color:var(--link);font-weight:normal}
header.top .sp{flex:1}
.pill{font-family:var(--mono);font-size:12px;color:var(--muted);border:1px solid var(--border);border-radius:3px;padding:.2em .8em}
.pill.run{color:var(--ok);border-color:var(--ok)}
.main{flex:1;display:flex;min-height:0}
aside.tree{width:240px;flex-shrink:0;background:var(--panel);border-right:1px solid var(--border);overflow-y:auto;padding:.4em 0}
aside.tree ul{list-style:none;margin:0;padding:0}
aside.tree ul ul{padding-left:1.2em}
aside.tree li{padding:.28em .6em .28em .8em;white-space:nowrap;border-left:2px solid transparent}
aside.tree li[aria-selected="true"]{border-left-color:var(--blue-hi)}
aside.tree li[aria-selected="true"]>a,aside.tree li[aria-selected="true"]>.lbl{color:var(--link)}
aside.tree li:hover>a,aside.tree li:hover>.lbl{color:var(--link)}
aside.tree li:focus{outline:none}
aside.tree li:focus-visible{outline:1px solid var(--link);outline-offset:-1px}
aside.tree a{color:var(--text);text-decoration:none}
.twisty{background:none;border:none;padding:.1em .3em;margin-right:.2em;cursor:pointer;color:var(--muted);vertical-align:middle}
.twisty:hover{color:var(--text)}
.lbl{cursor:pointer}
.chev{width:9px;height:9px;fill:none;stroke:currentColor;stroke-width:1.6;transform:rotate(-90deg)}
.chev.open{transform:none}
.spacer{display:inline-block;width:9px;margin-right:.2em;padding:.1em .3em}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:.5em}
.dot.up{background:var(--ok)}.dot.down{background:var(--crit)}.dot.held{background:var(--warn)}.dot.run{background:var(--blue-hi)}
.held{color:var(--warn)}
.content{flex:1;display:flex;flex-direction:column;min-width:0}
.tabbar{display:flex;background:#0d0d0d;border-bottom:1px solid var(--blue-hi);padding:.45em 1em 0 calc(240px + 1em)}
.tabbar a{color:var(--text);text-decoration:none;padding:.45em 1.4em;background:var(--panel);border:1px solid var(--border);border-bottom:none;border-radius:5px 5px 0 0;margin-right:.3em}
.tabbar a.on{background:var(--blue-hi)}
.tabbar a:hover:not(.on){background:var(--blue-dk)}
.tabbar a.sep{margin-right:2.2em}
.pane{flex:1;overflow-y:auto;overflow-x:auto;padding:.8em 1em 2em;min-width:0}
@media (max-width:760px){
.tabbar{padding:.45em 1em 0}
.main{flex-direction:column}
aside.tree{width:auto;border-right:none;border-bottom:1px solid var(--border);max-height:38vh}
header.top{flex-wrap:wrap}
table.grid{min-width:34em}
}
fieldset{border:1px solid var(--border);margin:0 0 1em;padding:.7em 1em;background:var(--panel)}
legend{padding:0 .4em}
fieldset label{margin-right:1.2em;line-height:2}
fieldset small,.arch{color:var(--muted);font-family:var(--mono);font-size:12px}
table.grid{border-collapse:collapse;width:100%;border:1px solid var(--border)}
table.grid th{background:var(--head);border:1px solid var(--border);padding:.4em .7em;text-align:left;font-weight:normal;white-space:nowrap}
table.grid th button{background:none;border:none;color:inherit;font:inherit;cursor:pointer;padding:0}
table.grid td{border:1px solid var(--border);border-top:0;padding:.4em .7em;background:var(--panel)}
table.grid tr:nth-child(even) td{background:var(--app)}
table.grid tr:hover td{color:#fff}
table.grid tr:hover td.pass{color:var(--ok)}
table.grid tr:hover td.fail,table.grid tr:hover td.crit{color:var(--crit)}
td.num,th.num{text-align:right;font-family:var(--mono)}
.pass{color:var(--ok)}.fail,.crit{color:var(--crit)}
button,select,input[type=text],input[type=search]{background:#404040;color:var(--text);border:1px solid #595959;border-radius:3px;padding:.3em .9em;font:inherit;font-size:13px}
button{cursor:pointer}
button:hover:not(:disabled){background:#595959}
button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--blue);border-color:var(--blue)}
button.primary:hover{background:var(--blue-hi);border-color:var(--blue-hi)}
button+button{margin-left:.5em}
input[type=checkbox],input[type=radio]{accent-color:var(--blue-hi)}
.toolbar{display:flex;gap:.6em;align-items:center;margin:.8em 0;flex-wrap:wrap}
.toolbar button.on{background:var(--blue-dk);border-color:var(--blue)}
pre.log{background:#0d0d0d;border:1px solid var(--border);padding:.8em 1em;font-family:var(--mono);font-size:12px;height:16em;overflow-y:scroll;margin:0}
pre.log .t-pass{color:var(--ok)}pre.log .t-fail{color:var(--crit)}
pre.preview{background:#0d0d0d;border:1px solid var(--border);padding:.8em 1em;font-family:var(--mono);font-size:12px}
pre.preview .cmd{color:var(--link)}
.refused{border:1px solid var(--warn);background:var(--panel);padding:.6em 1em;margin:1em 0}
.refused strong{color:var(--warn)}
a{color:var(--link)}
h3{font-size:13px;font-weight:bold;margin:1.2em 0 .5em}
ul.runs li{margin:.3em 0}
ul.runs .meta{color:var(--muted)}
`

// serveJS sorts the results grid and follows /live: new log lines
// append, the pill follows the running command, and a results change
// marks the table stale.
const serveJS = `(function(){
// The tree drills down from browser memory: the whole list ships in
// the page, and chevrons open and close without the server. One tab
// stop; arrows move, Right opens, Left closes, Enter selects.
(function(){
var tree=document.querySelector('aside.tree [role="tree"]');
if(!tree)return;
function rows(){return [].slice.call(tree.querySelectorAll('li[role="treeitem"]')).filter(function(li){
  for(var g=li.parentElement;g&&g!==tree;g=g.parentElement)
    if(g.hidden)return false;
  return true;
});}
function setOpen(li,open){
  var btn=li.querySelector(":scope > .twisty"), kids=li.querySelector(":scope > ul.kids");
  if(!btn||!kids)return;
  kids.hidden=!open;
  li.setAttribute("aria-expanded",open?"true":"false");
  var label=li.querySelector(":scope > .lbl"), link=li.querySelector(":scope > a");
  var name=label?label.textContent:(link?link.textContent:"");
  btn.setAttribute("aria-label",(open?"Collapse ":"Expand ")+name);
  btn.querySelector(".chev").classList.toggle("open",open);
}
function focusRow(li){
  rows().forEach(function(r){r.tabIndex=-1;});
  li.tabIndex=0;li.focus();
}
tree.addEventListener("click",function(ev){
  if(ev.target.closest("a"))return; // edition links navigate
  var li=ev.target.closest('li[role="treeitem"]');
  if(!li||!li.querySelector(":scope > ul.kids"))return; // hosts only
  setOpen(li,li.getAttribute("aria-expanded")!=="true");
  focusRow(li);
});
tree.addEventListener("keydown",function(ev){
  var li=ev.target.closest('li[role="treeitem"]');
  if(!li)return;
  var vis=rows(), i=vis.indexOf(li), open=li.getAttribute("aria-expanded")==="true";
  function go(j){if(vis[j]){ev.preventDefault();focusRow(vis[j]);}}
  if(ev.key==="ArrowDown")go(i+1);
  else if(ev.key==="ArrowUp")go(i-1);
  else if(ev.key==="Home")go(0);
  else if(ev.key==="End")go(vis.length-1);
  else if(ev.key==="ArrowRight"){
    if(li.querySelector(":scope > ul.kids")){
      ev.preventDefault();
      if(!open)setOpen(li,true);else go(i+1);
    }
  }
  else if(ev.key==="ArrowLeft"){
    if(open&&li.querySelector(":scope > ul.kids")){ev.preventDefault();setOpen(li,false);}
    else{var p=li.parentElement.closest('li[role="treeitem"]');if(p){ev.preventDefault();focusRow(p);}}
  }
  else if(ev.key==="Enter"||ev.key===" "){
    if(li.querySelector(":scope > ul.kids")){
      ev.preventDefault();
      setOpen(li,li.getAttribute("aria-expanded")!=="true");
    }else{
      var a=li.querySelector(":scope > a");
      if(a){ev.preventDefault();a.click();}
    }
  }
});
})();
function sortTable(table, col, num, dir){
  var rows=[].slice.call(table.rows,1), i;
  rows.sort(function(a,b){
    var x=a.cells[col].textContent, y=b.cells[col].textContent;
    if(num){x=parseFloat(x)||0;y=parseFloat(y)||0;return dir*(x-y);}
    return dir*x.localeCompare(y);
  });
  rows.forEach(function(r){table.tBodies[0].appendChild(r);});
}
document.querySelectorAll("table.grid th button").forEach(function(btn){
  var th=btn.closest("th"), table=th.closest("table");
  var col=[].indexOf.call(th.parentNode.children,th);
  var num=th.classList.contains("num"), dir=1;
  btn.addEventListener("click",function(){dir=-dir;sortTable(table,col,num,dir);});
});
var log=document.querySelector("pre.log"), pill=document.getElementById("running");
if(!("WebSocket" in window))return;
function connect(){
  var ws=new WebSocket((location.protocol==="https:"?"wss://":"ws://")+location.host+"/live");
  ws.onmessage=function(ev){
    var msg=JSON.parse(ev.data), i, div;
    if(msg.log&&log)for(i=0;i<msg.log.length;i++){
      div=document.createElement("div");
      if(msg.log[i].indexOf("- Pass")>=0)div.className="t-pass";
      if(msg.log[i].indexOf("- Fail")>=0)div.className="t-fail";
      div.textContent=msg.log[i];log.appendChild(div);
    }
    if(log)log.scrollTop=log.scrollHeight;
    if(pill&&msg.pill)pill.textContent=msg.pill;
  };
  ws.onclose=function(){setTimeout(connect,2000);};
}
connect();
})();
`
