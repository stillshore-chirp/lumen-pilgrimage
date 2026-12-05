#!/usr/bin/env python3
"""Prepare/check the fixed local XR controller asset package without network.

The profile merge follows the pinned assets-package MIT implementation;
registry inputs retain their separate W3C notice. See the asset attribution.
"""
from pathlib import Path
import argparse
import copy
import hashlib
import json
import shutil
import struct

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ASSET_ROOT = ROOT / 'public/xr-controllers'
UPSTREAM_COMMIT = 'f4992299601614adbfefd398dc8e281556bb7444'
SOURCE_MANIFEST_SHA256 = '7742770c6c99e4f16752459097bbe53aca75c98b22dad6989ffda26a3e08ef77'
IDS = ('meta-quest-touch-plus', 'meta-quest-touch-pro', 'oculus-touch-v3',
       'generic-trigger', 'generic-trigger-squeeze-thumbstick')
KNOWN = frozenset(IDS[:3])
RESPONSES = {'trigger': ['pressed'], 'squeeze': ['pressed'],
             'thumbstick': ['pressed', 'xaxis_pressed', 'yaxis_pressed'],
             'button': ['pressed']}

class PreparationError(ValueError):
    """Finite public error code; do not print raw paths or exception text."""
    def __init__(self, code, relative=None):
        super().__init__(code)
        self.code = code
        self.relative = relative

def load(path):
    return json.loads(path.read_text(encoding='utf-8'))

def blob(data):
    return hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()

def sha(data):
    return hashlib.sha256(data).hexdigest()

def encoded(value):
    return (json.dumps(value, indent=2, allow_nan=False) + '\n').encode()

def package_file(root, relative):
    if not isinstance(relative, str) or not relative or '\\' in relative or ':' in relative:
        raise PreparationError('INVALID_LOCAL_PATH')
    path = Path(relative)
    if path.is_absolute() or any(part in ('..', '.') for part in path.parts):
        raise PreparationError('INVALID_LOCAL_PATH')
    target = (root / path).resolve()
    if not target.is_relative_to(root.resolve()) or not target.is_file():
        raise PreparationError('MISSING_LOCAL_INPUT', relative)
    return target

def merge_profile(registry, info):
    # The exact current five asset inputs have empty overrides. Fail closed on a
    # new override or unhandled type rather than silently approximate upstream.
    if info.get('overrides') != {}:
        raise ValueError('NEW_OVERRIDES_REQUIRE_REFERENCE_REVIEW')
    if registry['profileId'] != info['profileId']:
        raise ValueError('PROFILE_ID_MISMATCH')
    result = {'profileId':registry['profileId'],'fallbackProfileIds':registry['fallbackProfileIds'],'layouts':{}}
    for group, original in registry['layouts'].items():
        for side in group.split('-'):
            layout = {'selectComponentId':original['selectComponentId'],'components':{}}
            gamepad = original.get('gamepad')
            if gamepad:
                layout['gamepadMapping'] = gamepad['mapping']
            for cid, component in original['components'].items():
                if not gamepad:
                    continue
                indices = {}
                if cid in gamepad['buttons']:
                    indices['button'] = gamepad['buttons'].index(cid)
                for index, axis in enumerate(gamepad['axes']):
                    if axis is not None and axis['componentId'] == cid:
                        indices[{'x-axis':'xAxis','y-axis':'yAxis','z-axis':'zAxis'}[axis['axis']]] = index
                if not indices:
                    continue
                root = cid.replace('-','_')
                typ = component['type']
                if typ not in RESPONSES:
                    raise ValueError('NEW_COMPONENT_TYPE_REQUIRES_REFERENCE_REVIEW')
                names = list(RESPONSES[typ])
                if side == 'none' and typ == 'squeeze':
                    names.append('pressed_mirror')
                responses = {}
                for name in names:
                    prefix = root+'_'+name
                    prop = 'xAxis' if name.startswith('xaxis_') else 'yAxis' if name.startswith('yaxis_') else 'button'
                    responses[prefix] = {'componentProperty':prop,'states':['default','touched','pressed'],
                                         'valueNodeProperty':'transform','valueNodeName':prefix+'_value',
                                         'minNodeName':prefix+'_min','maxNodeName':prefix+'_max'}
                layout['components'][cid] = {'type':typ,'gamepadIndices':indices,'rootNodeName':root,'visualResponses':responses}
            layout['rootNodeName'] = registry['profileId']+'-'+side
            layout['assetPath'] = side+'.glb'
            result['layouts'][side] = layout
    return result

def gltf(path):
    data = path.read_bytes()
    assert data[:4] == b'glTF' and struct.unpack_from('<I',data,4)[0] == 2
    assert struct.unpack_from('<I',data,8)[0] == len(data)
    size = struct.unpack_from('<I',data,12)[0]
    model = json.loads(data[20:20+size])
    if any('uri' in item for item in model.get('buffers', []) + model.get('images', [])):
        raise PreparationError('NON_EMBEDDED_MODEL_RESOURCE')
    if model.get('extensionsRequired') or model.get('extensionsUsed'):
        raise PreparationError('UNREVIEWED_MODEL_EXTENSION')
    return data, model

def runtime_subset(official, model_root):
    result = copy.deepcopy(official)
    excluded = [s for s in result['layouts'] if s not in ('left','right')]
    result['layouts'] = {s:l for s,l in result['layouts'].items() if s in ('left','right')}
    layouts, omissions, raw = {}, [], []
    for side, layout in result['layouts'].items():
        path = model_root/official['profileId']/(side+'.glb')
        data, model = gltf(path)
        names = [n.get('name') for n in model['nodes'] if n.get('name')]
        assert len(set(names)) == len(names), 'AMBIGUOUS_NODE_NAMES'
        name_set = set(names)
        advisory = {'side':side,'layoutRoot':{'name':layout['rootNodeName'],'exists':layout['rootNodeName'] in name_set},
                    'componentRoots':[],'missingVisualReferences':[]}
        plan = []
        for cid, component in layout['components'].items():
            advisory['componentRoots'].append({'component':cid,'name':component['rootNodeName'],'exists':component['rootNodeName'] in name_set})
            for rid, response in list(component['visualResponses'].items()):
                required = ['valueNodeName'] + (['minNodeName','maxNodeName'] if response['valueNodeProperty']=='transform' else [])
                missing = [{'field':key,'name':response[key]} for key in required if response[key] not in name_set]
                if missing:
                    advisory['missingVisualReferences'].extend({'component':cid,'response':rid,**m} for m in missing)
                    # Explicit reviewed exception: app does not bind menu slot7.
                    # Actual UA exposure is unknown; do not infer reservation.
                    if not (official['profileId'] in KNOWN and side=='left' and cid=='menu'
                            and component['gamepadIndices']=={'button':7} and rid=='menu_pressed'):
                        raise ValueError('UNEXPECTED_MISSING_VISUAL_NODE')
                    omissions.append({'side':side,'component':cid,'response':rid,'buttonIndex':7,
                                      'code':'APP_UNBOUND_MENU_VISUAL_NODES_MISSING','missing':missing,
                                      'reason':'No app action binds menu slot7; original GLB has no animation nodes. UA exposure is unverified.'})
                    del component['visualResponses'][rid]
                    continue
                plan.append({'component':cid,'response':rid,'gamepadIndices':component['gamepadIndices'],**response})
        roots = model['scenes'][model.get('scene',0)]['nodes']
        layouts[side] = {'assetPath':'profiles/'+official['profileId']+'/'+side+'.glb',
                         'rawBytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'gitBlobSha1':blob(data),
                         'attachObject':'GLTF.scene','authoredTransform':'preserve',
                         'sceneRoots':[{'index':i,'name':model['nodes'][i].get('name')} for i in roots],
                         'animationPlan':plan,'advisoryRootNamesRead':False}
        raw.append(advisory)
    return result, layouts, omissions, excluded, raw


def verified_sources(asset_root):
    manifest_path = package_file(asset_root, 'source-manifest.json')
    source_bytes = manifest_path.read_bytes()
    if sha(source_bytes) != SOURCE_MANIFEST_SHA256:
        raise PreparationError('SOURCE_MANIFEST_PIN_MISMATCH')
    sources = json.loads(source_bytes)
    if sources['upstreamCommit'] != UPSTREAM_COMMIT:
        raise PreparationError('UPSTREAM_REVISION_MISMATCH')
    seen = set()
    for item in sources['files']:
        relative = item['path']
        if relative in seen:
            raise PreparationError('DUPLICATE_SOURCE_FILE')
        seen.add(relative)
        data = package_file(asset_root, relative).read_bytes()
        if len(data) != item['bytes'] or sha(data) != item['sha256']:
            raise PreparationError('SOURCE_BYTES_MISMATCH', relative)
        if 'gitBlobSha1' in item and blob(data) != item['gitBlobSha1']:
            raise PreparationError('UPSTREAM_BLOB_MISMATCH', relative)
    return sources


def generated_package(asset_root, sources):
    profiles, runtime, findings, differences = [], {}, [], []
    for pid in IDS:
        registry = load(package_file(asset_root, 'source/registry/' + pid + '.json'))
        info = load(package_file(asset_root, 'source/asset-info/' + pid + '.json'))
        official = merge_profile(registry, info)
        reference_path = package_file(asset_root, 'source/official-profiles/' + pid + '.json')
        if official != load(reference_path):
            raise PreparationError('OFFICIAL_MERGE_MISMATCH')
        subset, layouts, omissions, excluded, raw = runtime_subset(official, asset_root / 'profiles')
        for side, layout in subset['layouts'].items():
            original = official['layouts'][side]
            if layout['selectComponentId'] != original['selectComponentId'] or set(layout['components']) != set(original['components']):
                raise PreparationError('INPUT_COMPONENTS_CHANGED')
            for cid, component in layout['components'].items():
                expected = original['components'][cid]
                if component['gamepadIndices'] != expected['gamepadIndices']:
                    raise PreparationError('INPUT_INDICES_CHANGED')
                if cid != 'menu' and component != expected:
                    raise PreparationError('APP_ANIMATION_CHANGED')
        profile_path = 'profiles/' + pid + '/profile.json'
        runtime[profile_path] = encoded(subset)
        profiles.append({'profileId': pid,
                         'representation': 'device-model' if pid in KNOWN else 'generic-proxy',
                         'profilePath': profile_path,
                         'officialFallbackProfileIds': official['fallbackProfileIds'],
                         'layouts': layouts, 'omittedAnimations': omissions, 'excludedLayouts': excluded})
        findings.append({'profileId': pid, 'layouts': raw, 'excludedLayouts': excluded})
        changes = []
        if 'none' in official['layouts']:
            changes.append({'jsonPointer': '/layouts/none', 'operation': 'remove',
                            'reason': 'OUTSIDE_LEFT_RIGHT_CONTROLLER_SCOPE'})
        if pid in KNOWN:
            changes.append({'jsonPointer': '/layouts/left/components/menu/visualResponses/menu_pressed',
                            'operation': 'remove', 'reason': 'APP_UNBOUND_MENU_VISUAL_NODES_MISSING'})
        differences.append({'profileId': pid, 'officialMergedSha256': sha(reference_path.read_bytes()),
                            'runtimeProfileSha256': sha(runtime[profile_path]), 'changes': changes})
    plus_v2 = load(package_file(asset_root, 'source/registry/meta-quest-touch-plus-v2.json'))
    plus = load(package_file(asset_root, 'source/registry/meta-quest-touch-plus.json'))
    if plus_v2['layouts'] != plus['layouts']:
        raise PreparationError('VERIFIED_FALLBACK_LAYOUT_CHANGED')
    manifest = {
        'schemaVersion': 1, 'upstreamCommit': UPSTREAM_COMMIT,
        'sourceManifestSha256': SOURCE_MANIFEST_SHA256,
        'schemaPath': 'manifest.schema.json', 'intakePath': 'intake.json',
        'supportedHandedness': ['left', 'right'], 'unsupportedHandednessPolicy': 'none-no-model',
        'modelAssetBytes': 'unchanged', 'defaultUnknownProfile': 'generic-trigger',
        'verifiedReportedFallbacks': [{'reportedProfileId': plus_v2['profileId'],
                                      'fallbackProfileIds': plus_v2['fallbackProfileIds'],
                                      'source': 'source/registry/meta-quest-touch-plus-v2.json',
                                      'sourceGitBlobSha1': 'c0ab743d4c6ff09b1f78e1846ee41165deb17388'}],
        'selection': 'reported-order-then-verified-fallback', 'profiles': profiles,
        'notices': ['ATTRIBUTION.md', 'notices/ASSETS-MIT.txt', 'notices/REGISTRY-LICENSE.md',
                    'notices/W3C-LICENSE.txt', 'notices/TRADEMARKS.txt',
                    'notices/ASSETS-README.md', 'notices/REPOSITORY-LICENSE.md'],
    }
    counts = {
        'layoutRootMissing': sum(not layout['layoutRoot']['exists'] for f in findings for layout in f['layouts']),
        'componentRootMissing': sum(not c['exists'] for f in findings for layout in f['layouts'] for c in layout['componentRoots']),
        'visualNodeReferenceMissing': sum(len(layout['missingVisualReferences']) for f in findings for layout in f['layouts']),
        'excludedNoneLayouts': sum(len(f['excludedLayouts']) for f in findings),
    }
    checks = {
        'officialMergedProfilesEqual': len(IDS),
        'sourceModelsVerified': sum(f['path'].endswith('.glb') for f in sources['files']),
        'runtimeActiveLayouts': sum(len(p['layouts']) for p in profiles),
        'runtimeVisualResponses': sum(len(layout['animationPlan']) for p in profiles for layout in p['layouts'].values()),
        'explicitOmittedMenuResponses': sum(len(p['omittedAnimations']) for p in profiles),
        'nonMenuComponentsAndIndicesUnchanged': True,
        'rawUpstreamComplete': not any(counts.values()), 'rawUpstreamFindings': counts,
        'runtimeSubsetNodeReferencesValid': True,
    }
    outputs = {
        **runtime, 'manifest.json': encoded(manifest),
        'profilesList.json': encoded({p: {'path': 'profiles/' + p + '/profile.json'} for p in IDS}),
        'profile-differences.json': encoded(differences),
        'raw-profile-findings.json': encoded(findings),
    }
    intake = {
        'schemaVersion': 1, 'adoptionDate': '2026-11-29',
        'repository': sources['repository'], 'upstreamCommit': UPSTREAM_COMMIT,
        'sourceManifestSha256': SOURCE_MANIFEST_SHA256,
        'generator': 'scripts/prepare-xr-controller-assets.py',
        'generatorSha256': sha(Path(__file__).read_bytes()),
        'transforms': ['Original GLB bytes unchanged',
                       'Fixed registry expansion and empty asset overrides reproduce official merged profiles',
                       'Runtime profiles remove only declared none layouts and unsupported menu7 animations',
                       'Advisory root names remain original findings; runtime uses GLTF.scene and verified visual nodes'],
        'verification': checks,
        'scope': 'CPU integrity and runtime metadata references; not rendering, HMD tracking, latency or GPU resource acceptance',
        'generatedFiles': [{'path': path, 'bytes': len(data), 'sha256': sha(data)} for path, data in sorted(outputs.items())],
    }
    outputs['intake.json'] = encoded(intake)
    return outputs, checks


def check_or_write(asset_root, output, write):
    sources = verified_sources(asset_root)
    outputs, checks = generated_package(asset_root, sources)
    if write:
        output.mkdir(parents=True, exist_ok=True)
        for item in sources['files']:
            relative = item['path']
            source = package_file(asset_root, relative)
            target = output / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.resolve() != target.resolve():
                shutil.copyfile(source, target)
        if (asset_root / 'source-manifest.json').resolve() != (output / 'source-manifest.json').resolve():
            shutil.copyfile(asset_root / 'source-manifest.json', output / 'source-manifest.json')
        for relative, data in outputs.items():
            target = output / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    expected = {item['path'] for item in sources['files']} | set(outputs) | {'source-manifest.json'}
    actual = {p.relative_to(output).as_posix() for p in output.rglob('*') if p.is_file()}
    if actual != expected:
        raise PreparationError('MISSING_OR_ORPHAN_DISTRIBUTION_FILE')
    for relative, data in outputs.items():
        if package_file(output, relative).read_bytes() != data:
            raise PreparationError('STALE_GENERATED_FILE', relative)
    verified_sources(output)
    return checks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--check', action='store_true', help='Check local inputs and generated files without network (default)')
    action.add_argument('--write', action='store_true', help='Reproduce generated data from verified local originals')
    parser.add_argument('--asset-root', type=Path, default=DEFAULT_ASSET_ROOT)
    parser.add_argument('--output', type=Path, help='Separate complete output tree; requires --write')
    parser.add_argument('--strict-upstream', action='store_true', help='Return2 while original raw references are incomplete')
    args = parser.parse_args()
    if args.output and not args.write:
        raise PreparationError('OUTPUT_REQUIRES_WRITE')
    source = args.asset_root.resolve()
    output = args.output.resolve() if args.output else source
    checks = check_or_write(source, output, args.write)
    print(json.dumps({'verifiedScope': 'local-originals-and-runtime-supported-subset', **checks}))
    return 2 if args.strict_upstream and not checks['rawUpstreamComplete'] else 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except PreparationError as error:
        record = {'error': error.code}
        if error.relative is not None:
            record['file'] = error.relative
        print(json.dumps(record))
        raise SystemExit(1)
    except (AssertionError, ValueError, KeyError, OSError, struct.error, TypeError):
        print('{"error":"INVALID_ASSET_PACKAGE"}')
        raise SystemExit(1)
