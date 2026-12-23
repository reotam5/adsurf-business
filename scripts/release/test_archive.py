import hashlib, io, json, pathlib, tarfile, tempfile, unittest
from archive import identity, MAX_METADATA


def packed(v):
    return json.dumps(v, separators=(',', ':')).encode()


class ArchiveTests(unittest.TestCase):
    def build(self, root, kind='index', fault=None):
        commit = 'a' * 40
        tag = 'adsurf-release-api:' + commit
        records = {}

        def blob(v):
            b = packed(v)
            d = 'sha256:' + hashlib.sha256(b).hexdigest()
            records['blobs/sha256/' + d[7:]] = b
            return {'mediaType': v.get('mediaType', 'application/vnd.oci.image.config.v1+json'), 'digest': d, 'size': len(b)}

        layer = b'fixture layer'
        ld = 'sha256:' + hashlib.sha256(layer).hexdigest()
        records['blobs/sha256/' + ld[7:]] = layer
        layer2 = b'second fixture layer'
        ld2 = 'sha256:' + hashlib.sha256(layer2).hexdigest()
        records['blobs/sha256/' + ld2[7:]] = layer2
        config = {'architecture': 'amd64', 'os': 'linux', 'config': {'Labels': {'org.opencontainers.image.revision': commit}}, 'rootfs': {'type': 'layers', 'diff_ids': [ld, ld2]}}
        if fault == 'arch':
            config['architecture'] = 'arm64'
        if fault == 'revision':
            config['config']['Labels']['org.opencontainers.image.revision'] = 'b' * 40
        cd = blob(config)
        manifest = {
            'schemaVersion': 2,
            'mediaType': 'application/vnd.oci.image.manifest.v1+json',
            'config': cd,
            'layers': [
                {'mediaType': 'application/vnd.oci.image.layer.v1.tar+gzip', 'digest': ld, 'size': len(layer)},
                {'mediaType': 'application/vnd.oci.image.layer.v1.tar+gzip', 'digest': ld2, 'size': len(layer2)},
            ],
        }
        md = blob(manifest)
        md['platform'] = {'architecture': 'amd64', 'os': 'linux'}
        ac = blob({'architecture': 'unknown', 'os': 'unknown', 'config': {}, 'rootfs': {'type': 'layers', 'diff_ids': []}})
        attestation = blob({'_type': 'https://in-toto.io/Statement/v0.1', 'predicateType': 'https://slsa.dev/provenance/v1', 'subject': [{'name': tag, 'digest': {'sha256': md['digest'][7:]}}]})
        ad = blob(
            {
                'schemaVersion': 2,
                'mediaType': 'application/vnd.oci.image.manifest.v1+json',
                'config': ac,
                'layers': [{'mediaType': 'application/vnd.in-toto+json', 'digest': attestation['digest'], 'size': attestation['size']}],
            }
        )
        ad.update(platform={'architecture': 'unknown', 'os': 'unknown'}, annotations={'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': md['digest']})
        children = [md, ad]
        if fault == 'only_attestation':
            children = [ad]
        if fault == 'two_amd64':
            children = [md, dict(md), ad]
        if fault == 'attestation_confusion':
            ad['platform'] = {'architecture': 'amd64', 'os': 'linux'}
            md['platform'] = {'architecture': 'unknown', 'os': 'unknown'}
        rootd = blob({'schemaVersion': 2, 'mediaType': 'application/vnd.oci.image.index.v1+json', 'manifests': children}) if kind == 'index' else dict(md)
        rootd.pop('platform', None)
        rootd['annotations'] = {'io.containerd.image.name': 'docker.io/library/' + tag, 'org.opencontainers.image.ref.name': commit}
        if fault == 'annotation':
            rootd['annotations']['io.containerd.image.name'] = 'docker.io/library/evil:' + commit
        records['index.json'] = packed({'schemaVersion': 2, 'mediaType': 'application/vnd.oci.image.index.v1+json', 'manifests': [rootd]})
        compat = {'Config': 'blobs/sha256/' + cd['digest'][7:], 'RepoTags': [tag], 'Layers': ['blobs/sha256/' + ld[7:], 'blobs/sha256/' + ld2[7:]]}
        if fault == 'tag':
            compat['RepoTags'] = ['evil:latest']
        if fault == 'config':
            compat['Config'] = 'blobs/sha256/' + ac['digest'][7:]
        if fault == 'layers':
            compat['Layers'] = []
        if fault == 'layer_order':
            compat['Layers'].reverse()
        if fault == 'root_size':
            rootd['size'] += 1
            records['index.json'] = packed({'schemaVersion': 2, 'manifests': [rootd]})
        records['manifest.json'] = packed([compat])
        ids = {cd['digest'], md['digest'], rootd['digest']}
        recorded = rootd['digest']
        if kind == 'classic':
            del records['index.json']
            recorded = cd['digest']
            ids = {recorded}
        if fault == 'tamper':
            records['blobs/sha256/' + cd['digest'][7:]] = b'changed'
        if fault == 'oversize':
            records['extra.json'] = b' ' * (MAX_METADATA + 1)
        if fault == 'traversal':
            records['../unsafe'] = b'x'
        path = pathlib.Path(root) / 'image.tar.gz'
        with tarfile.open(path, 'w:gz') as t:
            for name, b in records.items():
                i = tarfile.TarInfo(name)
                i.size = len(b)
                if fault == 'symlink' and name == 'manifest.json':
                    i.type = tarfile.SYMTYPE
                    i.linkname = '/etc/passwd'
                t.addfile(i, io.BytesIO(b))
        return path, commit, recorded, ids, ad['digest']

    def test_verified_classic_manifest_and_nested_index_shapes(self):
        for kind in ['classic', 'manifest', 'index']:
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as d:
                p, c, r, ids, a = self.build(d, kind)
                tag, allowed, config = identity(p, 'api', c, r)
                self.assertEqual(ids, allowed)
                self.assertNotIn(a, allowed)
                for runtime in ids:
                    self.assertEqual(identity(p, 'api', c, runtime)[1], ids)

    def test_fail_closed_graph_and_member_cases(self):
        for fault in [
            'arch',
            'revision',
            'only_attestation',
            'two_amd64',
            'attestation_confusion',
            'annotation',
            'tag',
            'config',
            'layers',
            'layer_order',
            'root_size',
            'tamper',
            'oversize',
            'traversal',
            'symlink',
        ]:
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as d:
                p, c, r, ids, a = self.build(d, fault=fault)
                with self.assertRaises(ValueError):
                    identity(p, 'api', c, r)

    def test_unrelated_and_attestation_recorded_id_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p, c, r, ids, a = self.build(d)
            for wrong in [a, 'sha256:' + 'f' * 64]:
                with self.assertRaises(ValueError):
                    identity(p, 'api', c, wrong)


if __name__ == '__main__':
    unittest.main()
