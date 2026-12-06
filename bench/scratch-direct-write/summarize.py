"""Report paired render-stage timings and counters from one driver launch."""

import json
import sys
from statistics import median


def rows_by_arm(run):
    return dict(zip(run["names"], run["per"], strict=True))


def stage(arm, name):
    index = arm["stages"].index(name)
    return [row[index] for row in arm["rows"]]


def sum_stages(arm, names):
    return [sum(values) for values in zip(*(stage(arm, name) for name in names), strict=True)]


def ratio(numerator, denominator):
    return median(n / d for n, d in zip(numerator, denominator, strict=True))


def breakdown(arm, name):
    adapter_names = [key for key in arm["stages"] if key == "liveFrame" or key.startswith("adapter.")]
    host = stage(arm, "pixi.render")
    adapter = sum_stages(arm, adapter_names) if adapter_names else [0.0] * len(host)
    after_pose = [a + h for a, h in zip(adapter, host, strict=True)]
    stages = " ".join(f"{key}={median(stage(arm, key)):.3f}" for key in arm["stages"])
    print(f"{name} frame={median(arm['total']):.3f} adapter={median(adapter):.3f} "
          f"host={median(host):.3f} afterPose={median(after_pose):.3f} | {stages}")
    return after_pose


def gap(first, second):
    quotient = ratio(second, first)
    return max(quotient, 1 / quotient) - 1


def report(data):
    print(f"play={data['play']['version']} n={data['n']} frames={data['frames']} "
          f"load={data['loadBefore']} -> {data['loadAfter']} gpu={json.dumps(data['gpu'], sort_keys=True)}")
    for skeleton, result in data["skeletons"].items():
        print(skeleton)
        by_arm = rows_by_arm(result["pair"])
        after_pose = {name: breakdown(arm, name) for name, arm in by_arm.items()}
        official = by_arm["off-staged"]
        official_host = stage(official, "pixi.render")
        bar = 3.0 if skeleton == "spineboy" else 1.25
        for name, durations in after_pose.items():
            if name.startswith("off"):
                continue
            paired = ratio(durations, official_host)
            verdict = f" {'PASS' if paired <= bar else 'STOP'} limit={bar:g}" if name == "direct" else ""
            print(f"{name} host-ratio={paired:.3f}{verdict} "
                  f"frame-ratio={ratio(by_arm[name]['total'], by_arm['off']['total']):.3f}")
        aa = rows_by_arm(result["aa"])
        for base in ["ours", "off", "off-staged"]:
            if f"{base}#1" not in aa:
                continue
            first, second = aa[f"{base}#1"], aa[f"{base}#2"]
            host = gap(stage(first, "pixi.render"), stage(second, "pixi.render"))
            print(f"A/A {base} host={100 * host:.2f}% frame={100 * gap(first['total'], second['total']):.2f}%")
        for name, counter in result["counters"].items():
            draws = counter["drawCallsPerFrame"]
            print(f"{name} nodes={counter['sceneNodes']} renderables={counter['renderables']} "
                  f"GL={counter['glTotalPerFrame']} draws={draws:g} "
                  f"uploadBytes={counter['uploadBytesPerFrame']} triangles={counter['trianglesPerFrame']} "
                  f"pipes={json.dumps(counter['pipeCallsPerFrame'], sort_keys=True)}")
        if "parity" in result:
            print(f"parity={json.dumps(result['parity'], sort_keys=True)}")
            samples = [sample['comparisons']['direct'] for sample in result['positions']['samples']]
            if all(sample["pass"] for sample in samples):
                floats = sum(sample["comparedFloats"] for sample in samples)
                error = max(sample["maxAbsPx"] for sample in samples)
                print(f"positions frames={len(samples)} floats={floats} maxAbsPx={error:.9f} "
                      f"sample0Checksums={json.dumps(samples[0]['fnv1aFloat32LE'], sort_keys=True)}")
            pixels = result['pixels']['direct']
            print(f"pixels bad={pixels['diff']['bad']} union={pixels['diff']['contentUnion']} "
                  f"badRatio={pixels['badRatio']:.8f} contentMismatch={pixels['contentMismatch']:.8f}")


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as source:
        report(json.load(source))
