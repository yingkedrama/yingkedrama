"""Inspect every layer (including deleted files), without extracting image paths."""
import sys,tarfile,json,re,hashlib
archive,service,report=sys.argv[1:]
checks=[]; violations=[]
with tarfile.open(archive,'r') as image:
    manifest=json.load(image.extractfile('manifest.json'))[0]
    for layer in manifest['Layers']:
        with tarfile.open(fileobj=image.extractfile(layer),mode='r|*') as contents:
            for member in contents:
                path=member.name.lstrip('./')
                if path.startswith('app/'):
                    if re.search(r'\.(?:tsx?|map|pem|key|p12|pfx)$',path) or re.search(r'/(?:test|tests|__tests__|\.git|\.env[^/]*)(?:/|$)',path):
                        violations.append(path)
                    if member.isfile():
                        handle=contents.extractfile(member)
                        previous=b''
                        while True:
                            block=handle.read(1024*1024)
                            if not block: break
                            if b'SHORTVIDEO_BUILD_SENTINEL_' in previous+block: violations.append(path+':sentinel')
                            previous=block[-128:]
                elif member.isfile():
                    handle=contents.extractfile(member);previous=b''
                    while True:
                        block=handle.read(1024*1024)
                        if not block: break
                        if b'SHORTVIDEO_BUILD_SENTINEL_' in previous+block: violations.append(path+':sentinel')
                        previous=block[-128:]
        checks.append(layer)
result={'service':service,'layersChecked':len(checks),'violations':sorted(set(violations)),'passed':not violations}
with open(report,'w') as file:json.dump(result,file,indent=2)
if violations:sys.exit('Image audit failed; see local report')
