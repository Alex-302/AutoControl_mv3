'use strict';if(!window.__code_9843uhi3r8d383){window.__code_9843uhi3r8d383=!0;HTMLCollection.prototype[Symbol.iterator]||(HTMLCollection.prototype[Symbol.iterator]=[][Symbol.iterator]);let k,g;const __acMaxRelayPosts=4;/* S-4: relay posts this frame ACCEPTS per probe. The extension
  posts exactly ONE relay into a frame per probe, so 4 leaves room for the documented page race
  (below) while capping the cost a flood can force: each accepted post means one elementsFromPoint,
  plus - smartMode with no anchor found - a getElementsByTagName("*") sweep and one SW round trip.
  Reset by the token broadcast, so it is per frame PER PROBE, never a lifetime counter. The cap is not
  free either: r() cannot tell a minted capability from an invented one, so well-formed posts with
  made-up capabilities consume this allowance and can cost the child its hop for the probe (header). */
window.addEventListener("message",r,!0);/* AC-MV3 (hover probe, closure round 2, 2026-12-31): THE PROBE REQUEST AND THE PROBE ANSWER ARE BOTH EXTENSION-OWNED.
  Everything that leaves this frame goes over chrome.runtime - a plain web page has no
  chrome.runtime, so a page can neither read an answer nor invent one. A MessageChannel port
  was rejected on purpose: a transferred port2 is delivered into the page MAIN world as
  event.data.port and the page can post into it, i.e. a port is a channel handle, not a
  closure. What starts a probe in a CHILD frame is a ONE-TIME HOP CAPABILITY (acCap): minted
  by the SW, handed to this frame by its own parent's ISOLATED world, redeemed once by the SW
  (first answer wins), and carrying the depth the SW baked into it at mint time. A page cannot invent
  one (its tail is random+time, and it crosses into the page only inside the relay post it is aimed
  at, so only that one frame's MAIN world ever sees it): a page may COPY a capability it observes and
  re-post it, what it cannot do is make up a fresh one. The "invent" wording above is about the
  ANSWER channel (chrome.runtime), not about this request, which the page can see by design. It cannot
  choose the depth it lands in, and cannot WRITE the chain-end flag: there is no `last` field read
  from the post, `last` is computed HERE from THIS frame's document. It is a function of the point
  the post carried (last = the hit at that point is NOT an IFRAME), so a page that supplies the
  point does INFLUENCE it - "the page cannot affect last" would be wrong. A parent page that floods
  its child with relay-shaped posts is inert ONLY while those posts are malformed: `r()` rejects a
  non-array point, a point of the wrong length and non-numeric coordinates LOCALLY - no walk, no
  answer, no SW round trip. A WELL-FORMED flood is NOT inert: `r()` cannot tell a minted capability
  from an invented one, so __acMaxRelayPosts well-formed posts carrying made-up capabilities from
  the parent consume the frame's whole per-probe allowance and cost the child this frame points at
  its hop for the REST OF THE PROBE (measured on these bytes: 3 such posts still leave room for the
  one real relay, 4 drop it). Repeats of one capability this frame has already ANSWERED are free -
  __acUsed drops them before the counter - so the eviction needs distinct strings. The number is
  counted from this frame's FIRST accepted post of the probe: with none accepted yet it takes
  __acMaxRelayPosts such posts, with one already accepted (the real relay itself, or an earlier hop's
  answer) it takes one fewer. The counter is
  re-armed only by the token broadcast or the top start, so a suppressed hop comes back with the next
  probe. A MALFORMED post can no longer consume the hop either: the SW leaves the capability
  unredeemed on an "unable" answer and budgets those attempts (file70, S-2). PRE-FIX NUMBERS ARE
  OFFLINE-ONLY, NOT REPRODUCIBLE FROM THIS REPO: on the pre-fix bytes the same flood took index 0 in
  9/9 rounds at every lead <= 0 ms and truncated the chain in 27/27, but those runs come from a
  throwaway harness under %TEMP% that loads its own pre-fix copies of these files, so they stay
  offline claims until that harness is committed.
  WHAT THE PAGE STILL INFLUENCES, stated precisely (it owns the DOM of its own subtree, and the
  down-relay is the only channel into a child frame): (a) the point a hop is measured at - a
  page that observes the capability aimed at its own child may re-post it with its own point,
  and because the SW keeps the FIRST answer for a capability, that hop's point, the winning
  frame at that depth and therefore WHICH list wins at that depth are page-influenced: raceable
  BY DESIGN; (b) through that same point, whether the hop reports an IFRAME (the chain continues)
  or not (the chain ends there with last=1) - layout is leverage; (c) what elementsFromPoint
  returns at all. What it can no longer do is name a depth, write the last flag directly, spend a
  hop with a malformed post, or invent entry strings.
  The MV2 rule `a.source==parent` is kept: a CHILD frame never accepts its own self-post, so the
  pre-emption above requires being the parent window - which is also the only page that can
  observe the capability. TOP-frame precision (review 2026-12-31): there parent===window, so a page CAN pass the source gate by posting this shape into its own top frame; that is inert, not a hole - r() cannot mint a depth, the SW drops the reply for a capability it never issued (drop:"cap"), and the top's real path (the chrome.runtime acProbeStart) never consults __acRelayN, so a bogus flood only buys itself __acMaxRelayPosts DOM walks. `probeSeq` is no longer read from the post at all (the SW ignores it);
  the isolated world echoes the capability and the SW derives the depth from its own mint
  table. Legacy fields are GONE with it: the saved sendResponse (`q`), `window.__acProbeSeq` and
  the `noTok`/`acSeq` markers of the 2026-12-28 mitigation - none of them is read by anybody, and
  a field nobody reads is only dead code to keep correct. Upstream note: file43.js was byte-identical to ext-mv2/unpacked/file43.js until
  2026-12-29; this request/answer protocol is deliberately ours (MV2 posted both ways). */
try{chrome.runtime&&chrome.runtime.onMessage&&chrome.runtime.onMessage.addListener((a,c,b)=>{if(!a)return;if("string"==typeof a.acProbeTok){window.__acProbeTok=a.acProbeTok;window.__acRelayN=0;return}/* only the TOP frame is started over chrome.runtime (so that request needs no capability); the token is still required, in the TYPEOF-GUARDED form - the guard is load-bearing: before the first broadcast both sides are undefined, so a bare !== lets a page post start a probe in a fresh document. The dpr division belongs to this runtime path only (the relay does not divide). */if(window==top&&a.acProbeStart&&"string"==typeof a.token&&Array.isArray(a.viewportPoint)){window.__acProbeTok=a.token;window.__acRelayN=0;var p=a.viewportPoint,dpr=window.devicePixelRatio||1;__acRun([p[0]/dpr,p[1]/dpr],a.smartMode,null,b);return!0}})}catch(e){/* no extension context in this frame - the probe simply stays inert */}
function __acUsed(){/* caps this frame has ANSWERED with (successfully), stored in the ISOLATED
  world: a page cannot read or clear it, so a re-post of an already-answered capability is dropped
  here instead of walking the DOM again. Marked ONLY on a successful answer (__acMark), never on a
  failed one: a frame that could not answer must stay able to try again with the same capability.
  Bounded (reset at 64) so a long-lived page cannot grow it without limit. */return window.__acUsedCaps||(window.__acUsedCaps={__n:0})}
function __acMark(c){if(!c)return;var u=__acUsed();if(u.__n>64){window.__acUsedCaps=u={__n:0}}u[c]=1;u.__n++}
function r(a){/* only a capability-carrying, WELL-FORMED relay starts a child probe. The
  {elemsFromPoint} answer branch of MV2 (and of the 2026-12-28 mitigation) is gone: an answer-shaped
  window post is a page post and is ignored, so the watch-then-replay residual measured in
  Test/LIVE-BASELINE.md sec 14b has no channel left. S-4: the point must be a 2-element array of
  finite NUMBERS - a cheap local reject, deliberately before any walk or SW round trip, so a flood of
  junk posts costs this frame nothing (the walk, the getElementsByTagName("*") sweep and the message
  are all behind it). The `a.source!=parent` rule is untouched and stays load-bearing: it is what
  keeps sibling and grandparent posts out, and it is why pre-empting a hop requires being the parent.
  No dpr division here - the coordinates were already converted by the frame that owns the host
  element (which is exactly why the relay is a postMessage and not a SW-addressed message: only that
  frame can measure its own IFRAME element). */if(!a||!a.data)return;var d=a.data,cap=d.acCap,e=d.viewportPoint;if("string"!=typeof cap||!Array.isArray(e)||2!==e.length||"number"!=typeof e[0]||!Number.isFinite(e[0])||"number"!=typeof e[1]||!Number.isFinite(e[1]))return;if(a.source!=parent)return;var u=__acUsed();if(u[cap])return;if((window.__acRelayN||0)>=__acMaxRelayPosts)return;window.__acRelayN=(window.__acRelayN||0)+1;__acRun(e,d.smartMode,cap,null)}
function __acRun(e,sm,cap,rp){/* e = [x,y] in THIS frame's viewport coordinates, sm = smartMode, cap = the capability this frame answers with (null in the top frame), rp = the extension-side sendResponse of the top request */var ans={acProbeAns:1,probeId:"string"==typeof window.__acProbeTok?window.__acProbeTok:"",last:0};if(cap)ans.acCap=cap;else ans.top=1;if(!Array.isArray(e)||2!==e.length||!Number.isFinite(+e[0])||!Number.isFinite(+e[1])){/* a malformed point must not throw in an isolated world (an uncaught throw would leave the chain hanging): report "could not answer". The SW takes NO data and, per S-2, does NOT spend the capability, so a failed attempt - the page's or ours - leaves the hop intact. What still bounds a capability is TWO budgets, and they are different limits
  in different worlds: __acProbeMaxUnable is the SW-side one (file70, counted PER CAPABILITY PER PROBE
  in the service worker) and refuses further could-not-answer answers for THIS capability;
  __acMaxRelayPosts is the frame-side one (this file, counted PER FRAME PER PROBE in the isolated
  world) and caps how many well-formed posts this frame accepts at all. Neither one is the other's
  substitute: spending one says nothing about the other. */ans.unable=1;__acSend(ans,cap,rp,null);return}var host=null;try{g=[];k=[];var c=document.elementsFromPoint(...e);c[0]&&c[0].shadowRoot&&(c=c[0].shadowRoot.elementsFromPoint(...e));for(var b=c[0];b;b=b.parentElement)m(b)&&l(b);if(sm&&!n()){for(var h of c.slice(1))m(h,!0)&&l(h);if(!n())if(b=t(c,f=>m(f,!0),...e))l(b);else{b=f=>(getComputedStyle(f).backgroundImage.match(/url\("(.+?)"\)/)||[])[1];for(var d of c)if(h=b(d)){l(d,["IMG",h]);break}n()||(d=t(c,b,...e))&&l(d,["IMG",b(d)])}}}catch(z){/* a document that cannot answer (detached, mid-navigation) reports inability instead of throwing; the capability stays live and the SW's timers end the probe */ans.unable=1;__acSend(ans,cap,rp,null);return}__acMark(cap);ans.elemsFromPoint=g;host=c&&c[0];var child=null;if(host&&"IFRAME"==host.tagName){try{var rc=host.getBoundingClientRect(),st=getComputedStyle(host);child={el:host,point:[+e[0]-rc.left-parseFloat(st.borderLeftWidth)-parseFloat(st.paddingLeft),+e[1]-rc.top-parseFloat(st.borderTopWidth)-parseFloat(st.paddingTop)],sm:!!sm};ans.relay=child.point;ans.last=0}catch(z){ans.last=1}}else ans.last=1;__acSend(ans,cap,rp,child)}
function __acSend(ans,cap,rp,child){if(window==top)try{rp&&rp(ans.unable?void 0:g)}catch(x){}/* the top frame also closes the tabs.sendMessage channel of _3e; _3e does not read that value any more, the SW aggregation is authoritative */try{chrome.runtime.sendMessage(ans,function(resp){/* the SW owns the child capability: it mints it at reply time, so the page cannot pre-name it. This post is the ONE step of the protocol the page can see - the child's MAIN world can read acCap (and therefore the probe token, which is the capability's prefix), which is exactly why a page can pre-empt a hop but not invent one. No reply (SW asleep, probe already closed) means this hop simply does not happen, and the SW's own settle/cap timers end the probe. */if(child&&resp&&"string"==typeof resp.acCap){try{child.el.contentWindow&&child.el.contentWindow.postMessage({viewportPoint:child.point,smartMode:child.sm,acCap:resp.acCap},"*")}catch(x){}}})}catch(x){}}
function n(){for(let a of g)if("A"!=a[0])return!0}function m(a,c){return String(a.currentSrc||a.src||a.href&&a.href.baseVal||a.href).match(/^[a-z]{2,5}:/)&&(!c||"A"!=a.tagName)&&
(!a.naturalWidth||3<a.naturalWidth&&3<a.naturalHeight)}function t(a,c,b,h){for(let e of a)for(let f of e.getElementsByTagName("*"))if(c(f)){var d=f.getBoundingClientRect();if(d.left<=b&&b<=d.right&&d.top<=h&&h<=d.bottom)for(d=0;d<=a.length;++d){let p=a[d];if(f==p)break;if(!p||p.contains(f))return a.splice(d,0,f),f}}}function l(a,c){c||(c=[a.tagName,a.currentSrc||a.src||a.href.baseVal||a.href]);for(let b=0;b<=k.length&&(!g[b]||c[0]!=g[b][0]||c[1]!=g[b][1]);++b)if(!k[b]||k[b].contains(a)){k.splice(b,
0,a);g.splice(b,0,c.concat(location.href));break}}};
