<script setup lang="ts">
import { withBase } from 'vitepress'

const groupQr = withBase('/images/wechat-group.png?v=20261224')
</script>

<template>
  <div class="wechat-group">
    <p>用微信扫码加入柠檬ERP 交流群。若二维码已过期，可添加微信 <strong>ZHZYM23</strong> 联系入群。</p>
    <a :href="groupQr" target="_blank" rel="noopener noreferrer">
      <img :src="groupQr" width="311" height="506" loading="lazy" alt="柠檬ERP 微信交流群二维码，点击查看原图" />
    </a>
  </div>
</template>

<style scoped>
.wechat-group { margin-top: 24px; text-align: center; }
.wechat-group p { color: var(--vp-c-text-2); margin: 0 0 16px; }
.wechat-group strong { color: var(--vp-c-text-1); }
.wechat-group a { display: flex; justify-content: center; }
.wechat-group img {
  flex: none;
  width: min(311px, calc(100vw - 32px));
  max-width: none;
  height: auto;
  margin: 0;
  border: 0;
  border-radius: 8px;
}
</style>
