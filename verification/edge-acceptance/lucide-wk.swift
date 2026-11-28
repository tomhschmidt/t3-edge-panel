import AppKit
import WebKit
@main struct Check {
  static var web: WKWebView!
  static var host: NSWindow!
  @MainActor static func main() {
    _ = NSApplication.shared
    NSApp.setActivationPolicy(.prohibited)
    let ui = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let cfg=WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    let mock=try! String(contentsOfFile: CommandLine.arguments[2],encoding:.utf8)
    cfg.userContentController.addUserScript(WKUserScript(source:mock,injectionTime:.atDocumentStart,forMainFrameOnly:true))
    web = WKWebView(frame:NSRect(x:0,y:0,width:1280,height:360),configuration:cfg)
    host=NSWindow(contentRect:web.frame,styleMask:[.borderless],backing:.buffered,defer:false)
    host.contentView=web
    web.loadFileURL(ui.appendingPathComponent("index.html"),allowingReadAccessTo:ui)
    DispatchQueue.main.asyncAfter(deadline:.now()+2) {
      web.evaluateJavaScript("""
        (()=>{const u=document.querySelector('.title-project svg');const box=u?.getBBox();return JSON.stringify({name:document.querySelector('h1')?.textContent,glyph:[box?.width,box?.height],provider:document.querySelector('.title-model img')?.naturalWidth});})()
        """) { value, error in
          print(value ?? "nil", error?.localizedDescription ?? "")
          exit(0)
        }
    }
    RunLoop.main.run()
  }
}
