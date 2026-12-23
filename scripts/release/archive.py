"""Verify portable Docker/OCI identity graphs before any Docker load."""

import hashlib, json, re, tarfile

DIGEST = re.compile(r'sha256:[0-9a-f]{64}')
BLOB = re.compile(r'blobs/sha256/([0-9a-f]{64})')
MAX_METADATA = 1024 * 1024
MAX_TOTAL_METADATA = 8 * 1024 * 1024
INDEX = 'application/vnd.oci.image.index.v1+json'
MANIFEST = 'application/vnd.oci.image.manifest.v1+json'


def identity(path, service, commit, image_id):
    wanted = 'adsurf-release-' + service + ':' + commit
    if not DIGEST.fullmatch(image_id):
        raise ValueError('Invalid recorded image identity')
    records = {}
    members = {}
    hashes = {}
    metadata_size = 0
    with tarfile.open(path, 'r|gz') as tar:
        for item in tar:
            name = item.name
            if name in members or name.startswith('/') or '..' in name.split('/') or not (item.isfile() or item.isdir()):
                raise ValueError('Unsafe image archive member')
            members[name] = item.size
            if not item.isfile():
                continue
            # Hash streams without retaining layers in memory. Docker load is not the
            # first place corrupted blob names are discovered.
            source = tar.extractfile(item)
            h = hashlib.sha256()
            parts = []
            retain = name in ['manifest.json', 'index.json'] or name.endswith('.json') or (BLOB.fullmatch(name) and item.size <= MAX_METADATA)
            if retain and item.size > MAX_METADATA:
                raise ValueError('Oversized image metadata')
            if retain:
                metadata_size += item.size
                if metadata_size > MAX_TOTAL_METADATA:
                    raise ValueError('Excess image metadata')
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                h.update(chunk)
                if retain:
                    parts.append(chunk)
            hashes[name] = 'sha256:' + h.hexdigest()
            match = BLOB.fullmatch(name)
            if match and hashes[name] != 'sha256:' + match[1]:
                raise ValueError('Image blob hash mismatch')
            if retain:
                records[name] = b''.join(parts)

    def parsed(name):
        if name not in records:
            raise ValueError('Missing or oversized image metadata')
        return json.loads(records[name])

    entries = parsed('manifest.json')
    if not isinstance(entries, list) or len(entries) != 1 or entries[0].get('RepoTags') != [wanted]:
        raise ValueError('Unexpected image tags')
    entry = entries[0]
    cp = entry.get('Config', '')
    if not re.fullmatch(r'(blobs/sha256/[0-9a-f]{64}|[0-9a-f]{64}\.json)', cp):
        raise ValueError('Invalid archive config path')
    config_digest = 'sha256:' + (cp.split('/')[-1].removesuffix('.json'))
    if hashes.get(cp) != config_digest:
        raise ValueError('Image config hash mismatch')
    config = parsed(cp)
    if config.get('architecture') != 'amd64' or config.get('os') != 'linux' or config.get('config', {}).get('Labels', {}).get('org.opencontainers.image.revision') != commit:
        raise ValueError('Image config provenance mismatch')
    diff_ids = config.get('rootfs', {}).get('diff_ids')
    layers = entry.get('Layers')
    if (
        not isinstance(diff_ids, list)
        or any(not isinstance(x, str) or not DIGEST.fullmatch(x) for x in diff_ids)
        or not isinstance(layers, list)
        or len(layers) != len(diff_ids)
        or any(x not in hashes for x in layers)
    ):
        raise ValueError('Image layer identity mismatch')
    allowed = {config_digest}
    if 'index.json' in records:
        root = parsed('index.json')
        descriptors = root.get('manifests')
        if root.get('schemaVersion') != 2 or not isinstance(descriptors, list) or len(descriptors) != 1:
            raise ValueError('Ambiguous archive root')
        descriptor = descriptors[0]
        annotations = descriptor.get('annotations', {})
        if annotations.get('io.containerd.image.name') != 'docker.io/library/' + wanted or annotations.get('org.opencontainers.image.ref.name') != commit:
            raise ValueError('Archive root annotation mismatch')

        def resolve(d):
            digest = d.get('digest', '')
            if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
                raise ValueError('Invalid descriptor digest')
            name = 'blobs/sha256/' + digest[7:]
            if hashes.get(name) != digest or d.get('size') != members.get(name):
                raise ValueError('Descriptor content mismatch')
            value = parsed(name)
            if value.get('schemaVersion') != 2 or value.get('mediaType') != d.get('mediaType'):
                raise ValueError('Descriptor type mismatch')
            return value

        selected = resolve(descriptor)
        allowed.add(descriptor['digest'])
        if descriptor.get('mediaType') == INDEX:
            children = selected.get('manifests')
            if not isinstance(children, list):
                raise ValueError('Missing platform manifests')
            runtime = [d for d in children if d.get('platform') == {'architecture': 'amd64', 'os': 'linux'}]
            if len(runtime) != 1:
                raise ValueError('Expected exactly one linux amd64 image')
            image_descriptor = runtime[0]
            for d in children:
                if d is image_descriptor:
                    continue
                a = d.get('annotations', {})
                if (
                    d.get('platform') != {'architecture': 'unknown', 'os': 'unknown'}
                    or a.get('vnd.docker.reference.type') != 'attestation-manifest'
                    or a.get('vnd.docker.reference.digest') != image_descriptor.get('digest')
                ):
                    raise ValueError('Unexpected non-runtime manifest')
                # Validate excluded descriptor bytes, but never add its identity to allowed.
                if d.get('mediaType') != MANIFEST:
                    raise ValueError('Invalid attestation descriptor')
                resolve(d)
            selected = resolve(image_descriptor)
            allowed.add(image_descriptor['digest'])
        elif descriptor.get('mediaType') != MANIFEST:
            raise ValueError('Unsupported archive root type')
        if selected.get('mediaType') != MANIFEST:
            raise ValueError('Not an image manifest')
        cd = selected.get('config', {})
        if cd.get('digest') != config_digest or cd.get('size') != members.get(cp):
            raise ValueError('OCI config differs from Docker config')
        oci_layers = selected.get('layers')
        if not isinstance(oci_layers, list) or len(oci_layers) != len(layers):
            raise ValueError('OCI layer count mismatch')
        for name, d in zip(layers, oci_layers):
            if name != 'blobs/sha256/' + str(d.get('digest', '')).removeprefix('sha256:') or hashes.get(name) != d.get('digest') or members.get(name) != d.get('size'):
                raise ValueError('OCI and Docker layer order mismatch')
    else:
        # Classic Docker save identifies the config directly. Layer tar bytes are
        # uncompressed and must equal the corresponding rootfs diff_id.
        if any(hashes[name] != diff_id for name, diff_id in zip(layers, diff_ids)):
            raise ValueError('Classic layer content mismatch')
    if image_id not in allowed:
        raise ValueError('Recorded image identity outside verified graph')
    return wanted, allowed, config
