/** How a hole looks: shared by the game and the menu background. */
import * as THREE from 'three';

/** Black disc that also clears the depth below it, so things falling in stay visible. */
export function holeMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: `
      varying vec2 vPos;
      void main() {
        vPos = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vPos;
      void main() {
        float d = length(vPos);
        vec3 c = mix(vec3(0.0), vec3(0.09, 0.08, 0.12), smoothstep(0.55, 1.0, d));
        gl_FragColor = vec4(c, 1.0);
        gl_FragDepth = 0.99999;
      }`,
    depthFunc: THREE.AlwaysDepth,
  });
}

export const discGeometry = () => new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2);
export const rimGeometry = () => new THREE.RingGeometry(1, 1.14, 48).rotateX(-Math.PI / 2);

/**
 * A hole of radius 1 at the group's origin: scale disc and rim by the radius.
 * City objects must be drawn after it (renderOrder 3), see cityView.ts.
 */
export function buildHole(color: string, disc = discGeometry(), rim = rimGeometry(), mat = holeMaterial()) {
  const group = new THREE.Group();
  const discMesh = new THREE.Mesh(disc, mat);
  discMesh.position.y = 0.03;
  discMesh.renderOrder = 1;
  const rimMesh = new THREE.Mesh(rim, new THREE.MeshBasicMaterial({ color }));
  rimMesh.position.y = 0.05;
  rimMesh.renderOrder = 2;
  group.add(discMesh, rimMesh);
  return {
    group,
    rim: rimMesh,
    setRadius(r: number) {
      discMesh.scale.setScalar(r);
      rimMesh.scale.setScalar(r);
    },
  };
}
