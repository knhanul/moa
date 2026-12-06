// No private memo or attachment is cached. Network failures remain explicit.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{if(event.request.method==='POST'&&new URL(event.request.url).pathname==='/api/share'){event.respondWith(fetch(event.request).catch(()=>Response.redirect(new URL('/share?shared=offline',self.location.origin),303)));}});
