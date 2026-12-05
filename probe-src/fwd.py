import socket, threading, sys
L=('127.0.0.1',27610); R=('192.168.1.12',2761)
def pipe(a,b):
    try:
        while True:
            d=a.recv(65536)
            if not d: break
            b.sendall(d)
    except Exception: pass
    finally:
        for s in (a,b):
            try: s.shutdown(socket.SHUT_RDWR)
            except Exception: pass
srv=socket.socket(); srv.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); srv.bind(L); srv.listen(64)
while True:
    c,_=srv.accept()
    try: r=socket.create_connection(R,timeout=10); r.settimeout(None)
    except Exception: c.close(); continue
    threading.Thread(target=pipe,args=(c,r),daemon=True).start()
    threading.Thread(target=pipe,args=(r,c),daemon=True).start()
